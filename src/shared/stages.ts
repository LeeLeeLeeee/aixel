import type { PixelSizeGame } from './pixelSize'
import type { UiAction, UiStageView } from './ui'
import type { PendingTileEdits, TileWorkspaceEdit, TileWorkspaceView } from './tileWorkspace'
import type { TestMapAreaPng, TestMapAreaReview, TestMapFile, TestMapUnderlayMaterial, TestMapView } from './tileTestMap'
import type { TileEdgeFile } from './tileEdgeShape'
import type { TileEdgeView } from './tileEdgeView'
import type { BaseMapFile, BaseMapView } from './tileBaseMap'
import type { EffectBetween, EffectCutMarks } from './effectStage'
import type { BodySize } from './bodySize'
import type { LayerSplitFailure } from './characterLayers'
import type { AixelCharacterTaskCommands, PixelBox, TaskResponse } from './characterTasks'
import type { PixelizationDisplay, PixelizationDraftMethod, PixelizationRequest, PixelizationTargetSize, StyleFeature, StyleRedrawResult, StyleRef } from './styles'
import type { RigChainRequest, RigChainRunResult, RigChainStage } from './rigChain'
import type { FinishSettings } from './finish'
import type { PaletteRef } from './palettes'
import type { CharacterTodosView } from './characterTodos'
/**
 * M2 약속: 단계 그래프, 판, 다시 요청, 시안, 검사 (plan 4-5, 6-3). Plain data only: the window, the main process
 * and the CLI use the same shapes. `src/core/stages/` (M2-stages) makes these values; the stage and library
 * screens (M2-screens) only read them. Explained in docs/contracts/m2-runs-stages.md.
 */

import type { QuarterSides, TilesetQuarterSidesView } from './quarterSides'
import type { CoverPlan, TileMotion, TileTransform } from "./tileKinds"
import type { AssetInputView, AssetUpstream, CandidateAssetInput, ConfirmNote, PictureSetPick } from './assetInputs'
import type { KindFinish, KindPanel, KindPanelView, PropState, PropColorChoice, PropColorPreview } from './kinds'
import type { LayeredDoc } from './layered/types'
import type { ItemForProp } from './propFromItem'
import type { EffectRole, RoleRules } from './effectRoles'
import type { PropCanvasResult, PropCanvasSide, PropCanvasSize, PropCanvasView } from './propCanvas'
import type { Direction, DirectionPicture, DirectionSetName } from './rig'
import type { PixelLogicalSize, RunRigSnapshot, RunTool, TilePaletteChoice } from './runs'
import type { CheckOffRow, CheckSettingsView } from './checkSettings'
import type { LayerPictureHistory, LayerPicturePaint, LayerPictureRequest, LayerPictureResize, LayerPictureResult, LayerPictureSelection } from './layered/pictureRequests'
import type { EdgeCheckReport, EdgeFix, EdgeReply, TileEdgeAskView } from './tileEdgeAsk'

/** A cell on the canvas, from the top-left. Painted areas and check marks are composite cells (not per layer). */
export interface CellPoint {
  x: number
  y: number
}

// ── 단계 그래프 ─────────────────────────────────────────────

/** The pixel character's base line. Branches (joints, parts, directions, motions) get their own ids later. */
export const PIXEL_CHARACTER_BASE = ['01-design', '02-pixel', '03-clean', '04-touch'] as const
export type PixelCharacterBaseStage = (typeof PIXEL_CHARACTER_BASE)[number]

/**
 * Stage id as stored under `stages/<stageId>/`. The base line uses the ids above; later branches use their own
 * (`05-joints`, `06-parts`, `07-directions`, `motion:<motionId>`), so this stays a string.
 */
export type StageId = string

/** Which line of the graph a stage sits on (plan 4-5: the graph branches after 04). M5 adds `rig` (05, 06) and
 * `directions` (07); ids and labels are in `./rig`. */
export type StageBranch = 'base' | 'rig' | 'directions' | 'motion'

/** Who produces a stage's result. A person always confirms; this is who fills the draft first. */
export type StageRunner = 'ai' | 'script' | 'human'

export interface StageDef {
  id: StageId
  /** `01 디자인`, `02 픽셀`, `03 정리`, `04 손질`. */
  label: string
  branch: StageBranch
  runner: StageRunner
  redoRunner?: StageRunner
  /** Stages whose confirmed version this stage starts from. Empty for the first stage. */
  inputs: StageId[]
  /** Open the first work draft from the confirmed input. */
  copyInput?: boolean
  /** Results are several candidates and the person picks one (01 디자인). */
  candidates: boolean
  /** Its draft opens in the editor for hand edits (04 손질). */
  editable: boolean
  /** After this stage is confirmed, the next stage starts by itself (02 → 03). It still keeps its own versions. */
  autoNext: StageId | null
  /** M6a. The kind panel the stage screen shows beside the picture (05 마무리, 06 자세, 04 프레임 of an effect). */
  kindPanel?: KindPanel
}

/** The stages of one asset, chosen by its kind and drawing method (plan 4-2: kind decides stages). */
export interface StageGraph {
  kind: string
  method: string
  stages: StageDef[]
  pngOnly?: true
  /** W245: expressions can be made from its confirmed 손질. */
  faces?: true
  /** A tileset drawn or assembled at the saved tile size. */
  nativeTiles?: true
  outline?: boolean
  /** M14b 「마무리」, on assets that can take an outline (the same ones as `outline`). */
  finish?: AssetFinishView
  /**
   * M6a. The stage whose confirmed version is sent to the game and shown in the library list: a kind's last stage, a
   * character's bundle stage (06 부위 with a part rig, else 04 손질). Missing: the drawing method's `exportStage`.
   */
  exportStage?: StageId
  /** The asset's direction set (07 is in the graph only then); null or absent without one. */
  directionSet?: DirectionSetName | null
  /** Sets 「방향 그림 더하기」 may add now; empty when the asset cannot take one (side view, already has one). */
  directionSetsToAdd?: DirectionSetName[]
  /** Sets the game's view or the body rules out, each with why (shown beside 「방향 그림 더하기」). */
  directionSetsBlocked?: { set: DirectionSetName; why: string }[]
  /** M10a. 「모형 단계 더하기」 may add the 모형 stage (a biped or quadruped part rig without it). */
  mannequinAddable?: boolean
  /** M41. A tileset: whether 「움직임: 흐르는 물」 is on, and why it cannot be turned on (quarter view, size). */
  tileMotion?: { on: boolean; why: string | null }
  /** M12c. The character has no body yet, so 「모형 단계 더하기」 asks for one (a character without a part rig). */
  mannequinNeedsBody?: boolean
  /** M12c. 「부위 리그 더하기」 may add 05 and 06 on the 모형's body (a character drawn without a part rig). */
  partRigAddable?: boolean
  /** M12d 이어서. 05 「AI로 관절 놓기」: a 직접 구성 rig without a 모형, whose 05 nobody can joint by hand (게). */
  aiJoints?: boolean
  /** M12d. 06 「부위로 몸 틀 초안 만들기」 of a part-rig character. */
  partsBody?: PartsBodyStatus
}

/** Why the 06 button waits (null: it may run), and the character's 몸 틀 drafted from its 06 with the draft's one line. */
export interface PartsBodyStatus {
  why: string | null
  /** 06 parts the run reads (0 while 06 cannot be read). */
  parts: number
  plan: { id: string; label: string; summary: string } | null
  /** 2판 2-12: 05 was jointed from the 모형, whose editor makes the 몸 틀: with no draft yet the 06 card is not shown. */
  fromModel?: boolean
}

// ── 판 ────────────────────────────────────────────────────

/** A confirmed version another stage (or asset) was made from, pinned by hash. Same shape as core `InputRef`. */
export interface InputVersionRef {
  assetId: string
  stageId: StageId
  version: number
  /** Document hash of that version. */
  hash: string
}

/** One confirmed version of a stage (`versions/v<N>.json`), as the screens list it. Versions are never removed. */
export interface StageVersionRow {
  cutChanges?: string
  /** W66 리뷰 10: 05 관절 only: the joints the screen draws over `preview`. */
  rig?: RunRigSnapshot | null
  outputChange?: UpstreamChange['outputChange']
  propFinish?: Extract<KindFinish, { kind: 'prop' }>
  version: number
  /** The versions it was made from: a 04 version names the 03 version its draft started at. */
  inputs: InputVersionRef[]
  /** The run whose result was taken into the draft last, or null when only a person or script filled it. */
  runId: string | null
  committedAt: string
  confirmNote?: ConfirmNote
  documentHash: string
  /** 01 디자인: which candidate became this version. */
  candidateId: string | null
  /** Sent to the game in an export bundle. */
  exported: boolean
  /** The export bundle version it went out as (게임에 보낸 판 vN), or null when not sent. */
  exportVersion?: number | null
  /** data: URL of the preview PNG, or null while it is not drawn yet. */
  preview: string | null
  /** 07 방향: this version's pictures per direction, base first (판 비교 shows them in a row). */
  directionPictures?: DirectionPicture[] | null
  /** M19: setting keys turned off when it was confirmed (`VersionFile.checksOff`); absent when none or confirmed before M19. */
  checksOff?: CheckOffRow[]
}

// ── 단계 상태 ──────────────────────────────────────────────

/**
 * - `empty`: no draft, no version (실행 기다림 or 아직 결과 없음).
 * - `working`: a draft exists and a run or a person is filling it (작업 중).
 * - `review`: a result waits for the person (내 차례: 시안 고르기, 결과 확인, 확정). Failing blocking checks show
 *   as 막힘 on top of this state (`StageView.blocked`).
 * - `confirmed`: the latest version is locked and nothing newer is pending (확정).
 * - `upstream-changed`: an input stage got a newer version than the one this stage used (앞이 바뀜).
 */
export type StageState = 'empty' | 'working' | 'review' | 'confirmed' | 'upstream-changed'

/** 앞이 바뀜: which input moved, from which version to which. */
export interface UpstreamChange {
  outputChange?: 'same-settings-rerender'
  key?: string
  asset?: AssetUpstream
  stageId: StageId
  /** The input version this stage's latest version and draft were made from. */
  used: InputVersionRef
  /** The newest confirmed version of that input. */
  latest: InputVersionRef
  /** Cells that differ between the two input versions (shown as orange squares). */
  changedCells: CellPoint[]
  /** Effect sheets use one-based cut numbers and a total instead of sending every changed cell across IPC. */
  frameDiff?: { cuts: number[]; changedCells: number; sheet: FrameSheet }
  /** Frame times (ms, in cut order) of the two input versions, when they differ: a new version may change only times. */
  frameTimes?: { before: number[]; after: number[] }
  /** M10f: said instead of the cell count, e.g. an 08's direction the new 07 no longer draws. */
  note?: string
  /**
   * M54: the two versions' sizes when they differ (a 경계 다듬기 시안 is the AI's own size, the joined one the canvas's).
   * Cells are not compared then: `changedCells` is empty and the two pictures are shown side by side.
   */
  resized?: { from: { width: number; height: number }; to: { width: number; height: number } }
  /**
   * M52: the two pictures compared (PNG data URLs), when the input stage's version previews are not them: a layered
   * prop's 레이어 편집 versions preview their base only, while 마무리 compares the layers laid on it.
   */
  pictures?: { used: string; latest: string }
}

/**
 * The person's answer to 앞이 바뀜.
 * - `keep`: keep using the old input; the mark goes away and `restart` stays possible later.
 * - `restart`: a new draft from the new input, clean; the old draft or version is laid underneath as a reference layer.
 */
export type UpstreamChoice = 'keep' | 'restart'

// ── 다시 요청 ──────────────────────────────────────────────

/** Where a redo starts from: the current draft, or the stage's input version (clean). */
export type RedoBase = 'draft' | 'input'
export type RegionReferenceKind = 'improved' | 'design'

/**
 * 다시 요청 네 가지 (plan 4-5). Earlier tries stay: a redo never removes candidates, drafts or versions.
 * - `reason`: the whole picture again with a reason added, from the current draft.
 * - `painted`: only the painted cells, from the current draft. Zero cells cannot be sent.
 * - `cuts`: only the chosen frames of a motion. M4; in M2 it is refused with a reason.
 * - `restart`: from the input version, a clean draft. `reason` is optional.
 */
export type RedoRequest =
  | { kind: 'reason'; reason: string }
  | { kind: 'painted'; reason: string; cells: CellPoint[]; omitReference?: boolean }
  | { kind: 'cuts'; reason: string; frameIds: string[]; overwriteHand?: boolean; between?: EffectBetween; extendFrom?: string }
  | { kind: 'restart'; reason: string | null }

/** 01 디자인 asks for new candidates instead of rewriting one. */
export interface DesignRedo {
  /** How many new candidates to ask for. */
  count: number
  /** Pixel character pose reference for this run. Uses the asset setting when omitted. */
  mannequinReference?: boolean
  /** Redo one candidate (시안 2를 다시 요청), or null for fresh ones from the request text. */
  fromCandidate: string | null
  /**
   * M54 「경계 다듬기」: a tileset joined from two materials redraws only the band where they meet. The app sends the
   * joined island and the band as the 칠한 곳만 다시 pictures; 02 puts the materials back outside the band.
   */
  band?: boolean
  /**
   * W83 E2: the band is the 허용 띠 of the 경계 모양 the 16조각 request kept (`edgeask.json` `asked.edge`). With
   * 칠한 곳만 다시 (막힌 조각만 다시 요청) the painted cells of an earlier result are redrawn and the result stays a band one.
   */
  edge?: boolean
}

// ── 01 디자인 시안 ─────────────────────────────────────────

export interface DesignCandidate {
  directMaterial?: true
  assetInputs?: CandidateAssetInput[]
  id: string
  /** 시안 1, 2, 3… in arrival order; never reused. */
  number: number
  /** The run that drew it, or null when the person added a picture by hand. */
  runId: string | null
  /** Tool that drew it: `claude`, `codex`, `agy`, or `human`. */
  tool: string
  /** The candidate it was redone from. */
  fromCandidate: string | null
  /** M54: drawn by 「경계 다듬기」 over the joined island; 02 then puts the materials back outside the band. */
  band?: true
  /** Cells corrected during composition, expressed as row-major indexes in this candidate's PNG. */
  tileJoinCorrections?: number[]
  tileJoinBefore?: string
  /** The run's note about it (실행 3 · Codex가 남긴 말: …), or null. */
  note: string | null
  /** Blob hash of the PNG in the asset's `blobs/`. */
  blob: string
  width: number
  height: number
  /** data: URL for the screen. */
  preview: string | null
  /** How a background candidate with a different aspect ratio will fill its canvas. */
  fitNotice?: string
  /** W175, a pixel background: `design` is only a picture to draw from, `drawn` one painted at the game's size. Kept with the candidate: a 시안 may come at that very size. */
  pixel?: 'design' | 'drawn'
  createdAt: string
}

export interface DesignCandidates {
  /** Arrival order; new candidates are appended (이 줄 끝에 붙음). */
  candidates: DesignCandidate[]
  /** The candidate the person is looking at to confirm, or null. Picking does not confirm. */
  pickedId: string | null
  autoPicked?: true
  draftSavedAt?: string
  /** Candidate ids per confirmed 01 version. */
  confirmed: { version: number; candidateId: string }[]
}

// ── 검사 ───────────────────────────────────────────────────

/** 막음: the stage cannot be confirmed while it fails. 알림: shown only. */
export type CheckLevel = 'block' | 'notice'

export interface StageCheck {
  id: string
  /** Short name shown in the list (`관절 이름과 계층`). */
  label: string
  level: CheckLevel
  ok: boolean
  /** One plain sentence: what is wrong and where, or why it passed. */
  text: string
  /** Short amount at the row's end, unit included: `2칸`, `31개`, `2쌍`, `눈 3칸 · 앞니 3칸`, `칸 표시 없음`. */
  amount: string
  /** Where it found the problem (pressing the row moves to the first cell). Capped; see `cellCount`. */
  cells: CellPoint[]
  areas?: { x: number; y: number; width: number; height: number }[]
  /** 관절 검사에서 모형과 다른 점의 뼈 ID. */
  joints?: string[]
  /** W95 조각 이음: every edge line 「이음 되돌리기」 puts back, the broken joins' and the ones that touch them in turn. */
  restoreAreas?: { x: number; y: number; width: number; height: number }[]
  /** One representative pixel on each side of a mismatched tile contact. */
  tilePairs?: [CellPoint, CellPoint][]
  /** All places found, before the cap. */
  cellCount: number
  /** The frame the cells are on; null for single-frame stages. */
  frameId: string | null
  /** 01: the candidate it checked. */
  candidateId: string | null
  /** A proposal exists for these cells (정리 제안 있음); the editor shows it in the proposal row. */
  proposalId: string | null
  /** M10c: a picture the check made (06 팔다리 굽힘), as the hash of a PNG blob of the asset. */
  picture?: string
  /** The stage view's copy of `picture` to show. */
  pictureUrl?: string
}

/** What was checked: the stage draft, a run's AI draft, or a confirmed version. */
export type CheckSubject = { kind: 'draft' } | { kind: 'ai-draft'; runId: string } | { kind: 'version'; version: number }

export interface CheckReport {
  subject: CheckSubject
  /** Hash of the document the checks read; a report for another hash is stale. */
  documentHash: string
  checkedAt: string
  checks: StageCheck[]
}

/** A suggested change the person takes or drops cell by cell (plan 4-1 제안, e.g. outline cleanup). */
export interface Proposal {
  id: string
  /** `둘레와 색이 다른 칸 · 정리 제안 있음`. */
  label: string
  reason: string
  layerId: string
  frameId: string
  cells: { x: number; y: number; before: string | null; after: string | null }[]
  changedCellCount?: number
  /** M5: the cells are in this rig shape's own image (외곽선 정리 per shape, `rigoutline`), not on the canvas.
   * Taking them changes the shape, so every cut that shows it changes. */
  shapeId?: string
}

// ── 게임 프로필이 없을 때 ──────────────────────────────────

/** Size and palette a new pixel character uses, from a game profile or the defaults below. */
export interface StageDefaults {
  source: 'profile' | 'default'
  /** The profile's game, or null for `default`. */
  gameId: string | null
  /** The game's display names from its profile (listProfiles). */
  name?: string
  folderName?: string
  view: 'side' | 'top'
  camera?: 'side' | 'top-down' | 'quarter'
  canvas: { width: number; height: number }
  /** Character height in cells, from feet to the top of the head. */
  characterHeight: number
  /** Fixed palette, or null: 02 suggests one from the chosen design and the person edits it in the editor. */
  palette: string[] | null
  /** Upper bound for a suggested palette. */
  maxColors: number
  /** The person typed the size in the new-asset request: 02 keeps it and never widens the canvas. */
  personSize?: boolean
  /** 02 widened the default canvas so a wide body fits at the same height; the size it started from. */
  widenedFrom?: { width: number; height: number }
  /**
   * W75 size: the body plan's game size taken when the character was made (bodySize.ts). `length`: the body is fitted to
   * `cells` long from the side and `characterHeight` stays the person height; `height`: `characterHeight` is `cells`.
   * None (사람형, 네발, no plan, a character made before): the height is `characterHeight`, as before.
   */
  bodySize?: BodySize
  /** The profile's own version (listProfiles), copied into the asset with it. */
  profileVersion?: number
  /** The height in the profile (listProfiles), before applying the character fallback. */
  referenceHeight?: number | null
  /** 게임 화면 높이(px). 새 캐릭터의 키를 제안할 때만 씁니다. */
  screenHeight?: number
  /** M6a. The profile's tile (listProfiles), for a prop's default tile size. */
  tileSize?: { width: number; height: number } | null
  /** M26. The library palette the profile links (listProfiles), the new-asset form's default palette. */
  paletteRef?: PaletteRef | null
  style?: string | null
  styleRef?: import('./styles').StyleRef | null
}

export type DrawingProfile = Pick<StageDefaults, 'view' | 'camera' | 'tileSize' | 'palette' | 'paletteRef' | 'style' | 'styleRef'>

/** The label people see for a game profile. */
export function gameLabel({ gameId, name, folderName }: { gameId: string | null; name?: string; folderName?: string }): string {
  return name || folderName || (gameId ? `이름 없는 게임 · ${gameId.slice(0, 6)}` : '프로필')
}

/** Used when the library has no game profile, or the asset was made with 프로필 없음. */
export const NO_PROFILE_DEFAULTS: StageDefaults = {
  source: 'default',
  gameId: null,
  view: 'side',
  canvas: { width: 64, height: 64 },
  characterHeight: 48,
  palette: null,
  maxColors: 32
}

// ── 단계 화면에 주는 값 ─────────────────────────────────────

/**
 * 흠 12: on an effect's 04 프레임 and 05 마무리 the pictures (draft, versions, run results) are every cut on one sheet,
 * left to right and then down, `columns` cuts a row, each `width`×`height`. Cells of cut `frameIds[i]` sit there.
 */
export interface FrameSheet {
  frameIds: string[]
  width: number
  height: number
  columns: number
}

/** M14b: the asset's 「마무리」 setting (null: off) and, when the bundle in the game went out with another one, a line saying so. */
export interface AssetFinishView {
  settings: FinishSettings | null
  sent: string | null
}

/** M14b: what a preview needs to show 「마무리 후」: the setting and the palette of the document shown. */
export interface StageFinish {
  settings: FinishSettings
  palette: string[]
}

export interface TilesetMaterialUpdate {
  slot: 'upper' | 'lower'
  name: string
  latest: InputVersionRef
}

/**
 * `touch`: the 손질본 has cells changed by hand. `finish` (W60n 리뷰 2): the 마무리 작업본 has work not confirmed yet.
 * Both are asked once: the next call passes their tokens in `allowed`. `weights` says whether the 변형 비율 saved in
 * that 작업본 went over to the new one ('lost': the new tiles have another number of variants).
 * `palette`: review the color changes before running 픽셀화. The next call passes the choice for that 시안 version.
 */
export type TilesetRebuild = { kind: 'ready'; weights?: 'kept' | 'lost' } | { kind: 'touch'; touch: string; cells: number }
  | { kind: 'finish'; finish: string } | { kind: 'palette'; version: number; preview: TilePaletteReview }

export interface TilesetRebuildPaletteChoice { version: number; palette: TilePaletteChoice }

export interface PartEditCounts {
  moved: number
  hidden: number
  points: number
}

export interface PartGuide {
  id: string
  color: string
  spans: { x: number; y: number; width: number }[]
}

/** W75: the character's body plan as its screens name it (bodyWords.ts). */
export interface StageBody {
  /** The plan's part names by part id (물고기 `fin_l` → 왼 가슴지느러미). */
  labels: Record<string, string>
  /** 사람형·네발 틀: arms and legs, named by the shared words. False on a plan made of parts. */
  limbs: boolean
  /** How many 디딤 parts the plan stands on (2 or more: the 모형 다리 check blocks 확정). */
  plants: number
}

/** W185: a wall or door design larger than its grid, with the button that draws it again on the grid. */
export interface GridRedraw { text: string; label: string }

export interface LimbDepthWarning {
  chain: string
  leg: boolean
  /** Which pair, on a body with more than one pair of legs (「앞쪽 두 다리」). */
  pair?: string
  applied: boolean
  pairs: { near: string; far: string }[]
}

/** One stage as the stage screen and the library row read it. */
/** W233 레이어. */
export interface LayersView {
  /** The last split that was refused; the draft from before it is as it was. */
  failure: LayerSplitFailure | null
  /** The 손질 version confirming makes, when the joined picture differs from the 손질 it was split from. */
  nextTouch: number | null
  confirmWhy: string | null
}

export interface StageView {
  layers?: LayersView
  limbDepthWarnings?: LimbDepthWarning[]
  /** Counts up with each view the app answers or pushes: a push can arrive after a reply sent later than it. */
  order?: number
  /** 01 of a wall or door whose picked 시안 does not fit its grid. */
  gridRedraw?: GridRedraw
  /** null allows fallback to a plan kept by an older app. */
  coverPlan?: CoverPlan | null
  materialProfile?: DrawingProfile
  /** The current 모형 picture and transparent guide, with the latest edit still in the draft history. */
  model?: { picture: string; guide: string; lastEdit: string | null }
  tilesetUpdates?: TilesetMaterialUpdate[]
  /** W61c: 「그림판 크기 바꾸기」 on the 손질 of a one-picture prop. */
  propCanvas?: PropCanvasView
  /** M14b: set on stages whose pictures go to the game while 「마무리」 is on. */
  finish?: StageFinish | null
  scene?: { settingsHash: string }
  /** W209: the UI set of a UI asset's one stage. */
  ui?: UiStageView
  inputCopyWarnings?: string[]
  methodScript?: { inputs: { version: number; preview: string | null; panel: unknown }[] }
  assetInputs?: AssetInputView[]
  confirmReason?: { checks: string[]; text: string }
  /** M10f fix: why the newest version cannot go to the game (a confirmed 07 drawn on a 06 with another picture). */
  sendWhy?: string | null
  assetId: string
  def: StageDef
  state: StageState
  /** Failing blocking checks on what waits for confirmation (막힘 when > 0). */
  blocked: number
  versions: StageVersionRow[]
  /** The draft, if any: where it started and whether it differs from the latest version. */
  draft: {
    documentHash: string
    layered?: true
    originalSize?: true
    regionReference?: RegionReferenceKind
    referenceOrigin?: string
    /** W66 리뷰 10: 05 관절 only: the joints the screen draws over `preview`. */
    rig?: RunRigSnapshot | null
    /** The joints generated before editing the first 05 draft. */
    startRig?: RunRigSnapshot | null
    /** The version of this stage or the input version it started from (작업본 · 03 정리 v2에서 시작). */
    startedFrom: InputVersionRef | null
    matchesLatest?: boolean
    /** Cells changed since it started (고친 칸 5개 · 확정 전). */
    changedCells: number
    changedFrames?: number
    cutChanges?: string
    preview: string | null
    /**
     * M26 C 리뷰 2: 02 started from 01 and edited since: the preview of the draft as it started (the 02 script's
     * result), so the 01 picture keeps the place the script gave it when the body is moved or resized. Absent otherwise.
     */
    startPreview?: string | null
  } | null
  /** Set when `state` is `upstream-changed`. */
  upstream: UpstreamChange[]
  /** W60l: the person chose 「다시 시작」 from a newer input and that run has not been taken in yet. */
  restartPending?: boolean
  /** 07 방향: the draft's (or else the latest version's) directions one by one, the base first. */
  directionPictures?: DirectionPicture[] | null
  /** 07 방향: the base even before any direction has been drawn. */
  directionBase?: Direction
  /** 07 방향: the base when restarting from each confirmed parts version. */
  directionInputBases?: Record<number, Direction>
  /** Asset request, editable on 01 디자인 until the first candidate. */
  designRequest?: string
  hasDesignReferences?: boolean
  /** 01 디자인 only. */
  design: DesignCandidates | null
  checks: CheckReport | null
  proposals: Proposal[]
  /** The run on this stage that is queued, running, or whose result waits (from runs.ts), or null. */
  activeRunId: string | null
  /** Why 확정 is off, or null when the person may confirm (꺼진 버튼 옆의 까닭). */
  confirmWhy: string | null
  /** Draft's confirm reason before the body run's temporary block, used to keep the action in place. */
  confirmWhyWithoutBodyRun?: string | null
  /** Why 다시 요청 is off, or null. */
  redoWhy: string | null
  /** 02 픽셀 of a character: why the pixel draft cannot be made from this 디자인 판, by version. Absent for the others. */
  restartWhy?: Record<number, string>
  /** M6a. Set on stages whose `def.kindPanel` is set. */
  kindPanel?: KindPanelView
  /** M7a. Why the asset cannot be edited, run or confirmed now (a game copy is migrating it), or null. */
  heldWhy?: string | null
  /** 흠 12: set when the previews are sheets of every cut (the draft's, else the latest version's layout). */
  frameSheet?: FrameSheet | null
  /** W66 At1-8: a picture set's directions and cuts (all directions' cuts together). */
  pictureSetSize?: { directions: number; cuts: number }
  /** 06 부위 only: the parts of the draft (else the latest version), by id, for 「가려진 곳 그리기」 to pick by name. */
  partIds?: string[]
  partGuide?: PartGuide[]
  partEdits?: { draft: PartEditCounts | null; versions: Record<number, PartEditCounts> }
  /** M19: keys turned off that apply to this stage (검사 목록 끝 줄, 확정 안내). Empty when none. */
  checksOff?: CheckOffRow[]
  /** W75: a character's body plan, for part and joint names and the words of its checks. */
  body?: StageBody
}

export interface StageTarget {
  root: string
  assetId: string
  stageId: StageId
}

export interface DesignReference {
  src: string
  kind: 'design' | 'improved'
  origin?: string | null
  fit?: { source: PixelBox; result: PixelBox }
  /** The names and mapped boxes on this stage's pinned source. Null means no usable record. */
  features?: DesignFeature[] | null
  featuresUnavailable?: string
}

export type StageResult<T extends StageView = StageView> = { ok: true; stage: T; message: string | null } | { ok: false; error: string; stage: StageView | null }

export interface AixelStagesApi extends AixelCharacterTaskCommands {
  /** Every stage of an asset, graph order. */
  characterTodos(target: Omit<StageTarget, 'stageId'>): Promise<CharacterTodosView>
  rebuildTileset(target: Omit<StageTarget, 'stageId'>, allowed?: string[], palette?: TilesetRebuildPaletteChoice): Promise<
    { ok: true; result: TilesetRebuild } | { ok: false; error: string }>
  /** W61c: the prop's 손질 on a new canvas, as its next version; 마무리 starts again from it. `documentHash`: the 손질 seen. */
  resizePropCanvas(target: Omit<StageTarget, 'stageId'>, size: PropCanvasSize, side: PropCanvasSide, documentHash: string, allowCut: boolean): Promise<
    { ok: true; result: PropCanvasResult } | { ok: false; error: string }>
  onCharacterTodosChanged(listener: (target: Omit<StageTarget, 'stageId'>) => void): () => void
  setOutline(target: { root: string; assetId: string }, required: boolean): Promise<{ ok: true } | { ok: false; error: string }>
  /** M14b: the asset's 「마무리」 (every step off removes it). */
  setAssetFinish(target: { root: string; assetId: string }, settings: FinishSettings): Promise<{ ok: true } | { ok: false; error: string }>
  listStages(target: { root: string; assetId: string }): Promise<{ ok: true; graph: StageGraph; stages: StageView[] } | { ok: false; error: string }>
  readDesignReference(target: Pick<StageTarget, 'root' | 'assetId'> & { stageId?: string }): Promise<DesignReference | null>
  onDesignReferenceChanged(listener: (target: Pick<StageTarget, 'root' | 'assetId'>) => void): () => void
  readStage(target: StageTarget): Promise<StageResult>
  openStage(target: StageTarget): Promise<StageResult>
  /** 01: look at a candidate before confirming. */
  addDesignRender(target: StageTarget, version: InputVersionRef, pick: PictureSetPick): Promise<StageResult>
  /** W90 토리 ①: the 시안 `fromId` (picture `seenBlob`) with the cells `erased` (1 byte a cell) cleared, as a new 시안 beside it. */
  addErasedCandidate(target: StageTarget, fromId: string, seenBlob: string, erased: Uint8Array): Promise<StageResult>
  pickCandidate(target: StageTarget, candidateId: string, automatic?: boolean): Promise<StageResult>
  /** Locks the draft (or the picked candidate) as the next version. `documentHash` is what the person saw. */
  confirmStage(target: StageTarget, documentHash: string, note?: ConfirmNote | null, pixelization?: KindDesignTake, testMapRevision?: number): Promise<StageResult>
  /** W66 U14 「정리 없이 넘기기」: the confirmed 픽셀 판 becomes the 정리 판 as it is. */
  skipClean(target: StageTarget): Promise<StageResult>
  /** The answer to 앞이 바뀜 for one input stage. */
  chooseUpstream(target: StageTarget, inputStageId: StageId, choice: UpstreamChoice, pick?: PictureSetPick): Promise<StageResult>
  /**
   * M6a. Replaces the draft's finishing values (grip, anchor, box, light point, pose points, 반복) as one undoable
   * value edit on `['finish']`. `draftHash` is the draft the person moved them on; a draft changed since is refused.
   */
  addTileVariant(target: StageTarget, side: 'upper' | 'lower', draftHash: string): Promise<StageResult>
  removeTileVariant(target: StageTarget, side: 'upper' | 'lower', cut: string, draftHash: string): Promise<StageResult>
  previewTilePalette(target: StageTarget, inputVersion: number, logicalSize?: PixelLogicalSize, additions?: string[]): Promise<TilePalettePreview>
  previewTileTransform(target: StageTarget, transform: TileTransform, draftHash: string): Promise<TilePreviewResult>
  transformTile(target: StageTarget, transform: TileTransform, draftHash: string): Promise<StageResult>
  confirmPendingClose(names: string[], stored: boolean): Promise<boolean>
  readPendingTiles(target: StageTarget): Promise<PendingTileEdits | null>
  savePendingTiles(target: StageTarget, previous: PendingTileEdits | null, next: PendingTileEdits | null): Promise<void>
  readTileWorkspace(target: StageTarget): Promise<TileWorkspaceView | null>
  editTileWorkspace(target: StageTarget, hash: string, edit: TileWorkspaceEdit): Promise<StageResult<StageView & { savedHash: string }>>
  /** W82 T1: the tileset's 시험 맵 with its two materials and, once 마무리 has them, its 16 pieces. */
  readTestMap(target: StageTarget): Promise<TestMapView | null>
  readTestMapAreaReview(target: StageTarget): Promise<TestMapAreaReview | null>
  putTestMapAreaPng(target: StageTarget, url: string): Promise<TestMapAreaPng>
  readTestMapAreaPngs(target: StageTarget, refs: TestMapAreaPng[]): Promise<Record<string, string | null>>
  /** Saves the map when the file is still at `map.revision`; the reply holds the saved file. */
  saveTestMap(target: StageTarget, map: TestMapFile, base: TestMapFile): Promise<{ ok: true; map: TestMapFile } | { ok: false; error: string }>
  /** W84: confirmed materials of the tileset's tile size, to lay under its 빈 곳 (보기 설정, not saved). */
  listTestMapUnderlays(target: StageTarget): Promise<TestMapUnderlayMaterial[]>
  /** W83 E1: the 16-piece tileset's 경계 모양 with its two materials and map; null for anything else. */
  readEdgeShape(target: StageTarget): Promise<TileEdgeView | null>
  /** Saves the shape when the file is still at `file.revision` (0 before the first save); the reply holds the saved file. */
  saveEdgeShape(target: StageTarget, file: TileEdgeFile, remove: boolean, base: TileEdgeFile | null): Promise<{ ok: true; map: TileEdgeFile } | { ok: false; error: string }>
  /**
   * W83 E2: the 16조각 request of a tileset joined from two materials by its 경계 모양 (core `edgePieces.ts`); null for
   * any other asset, which keeps the 16조각 stages as they were.
   */
  readEdgeAsk(target: StageTarget): Promise<TileEdgeAskView | null>
  saveEdgePrep(target: StageTarget, band: number, text: string): Promise<EdgeReply<{ view: TileEdgeAskView }>>
  /** Before 「AI에게 맡기기」: the app's island as a 시안, picked; the run redraws it (`design.edge`). */
  askEdge(target: StageTarget, band: number, text: string): Promise<EdgeReply<{ base: string; draftHash: string }>>
  takeEdgeAppShape(target: StageTarget): Promise<EdgeReply<{ view: TileEdgeAskView }>>
  dropEdgeResult(target: StageTarget, candidateId: string): Promise<EdgeReply<{ view: TileEdgeAskView }>>
  checkEdgeResult(target: StageTarget, candidateId: string): Promise<EdgeReply<{ report: EdgeCheckReport }>>
  fixEdgeResult(target: StageTarget, candidateId: string, fix: EdgeFix): Promise<EdgeReply<{ view: TileEdgeAskView }>>
  /** W83 W2: 되돌리기 of fixes: the result goes back to `back`, the fixes' 시안 `made` are put away. */
  restoreEdgeResult(target: StageTarget, back: string, made: string[]): Promise<EdgeReply<{ view: TileEdgeAskView }>>
  /** 받기: 디자인 확정 → 픽셀 → 정리 (again: goes on from the step that stopped). */
  acceptEdgeResult(target: StageTarget, candidateId: string): Promise<EdgeReply<{ view: TileEdgeAskView }>>
  /** The received 16 pieces as 정리 confirmed them (PNG data URLs, piece order), or null before 받기 ends. */
  readEdgeReceived(target: StageTarget): Promise<EdgeReply<{ pieces: string[] | null }>>
  /** W82 T3: the material's 바탕과 장식 test map with its variants, or null for anything but a material. */
  readBaseMap(target: StageTarget): Promise<BaseMapView | null>
  saveBaseMap(target: StageTarget, map: BaseMapFile, base: BaseMapFile): Promise<{ ok: true; map: BaseMapFile } | { ok: false; error: string }>
  /** Asks for a PNG and keeps it as a decoration picture; null when the window is closed. */
  importBaseDeco(target: StageTarget): Promise<{ ok: true; picture: { hash: string; ext: 'png' }; url: string; name: string; paletteProblem: string | null } | { ok: false; error: string } | null>
  layerPictureHistory(target: StageTarget): Promise<LayerPictureHistory>
  cancelLayerPictures(runId: string): Promise<boolean>
  requestLayerPictures(target: StageTarget, seenHash: string, request: LayerPictureRequest): Promise<LayerPictureResult>
  putLayerImage(target: StageTarget, seenHash: string, layerId: string, png: string | LayerPictureSelection | LayerPicturePaint): Promise<StageResult>
  resizeLayerPicture(target: StageTarget, seenHash: string, layerId: string, resize: LayerPictureResize): Promise<StageResult>
  stopHoldingItem(target: StageTarget, draftHash: string): Promise<StageResult>
  setFinish(target: StageTarget, finish: KindFinish, draftHash: string): Promise<StageResult>
  /** M41 06 움직임: one undoable edit of `finish.motion` with its reason (m41-tile-motion.md 1-2). */
  setTileMotion(target: StageTarget, draftHash: string, motion: TileMotion, reason: string): Promise<StageResult>
  /** M41: the moving side's material (newest confirmed version) as the pattern. */
  takeTileMotionMaterial(target: StageTarget, draftHash: string): Promise<StageResult>
  /** M41: a Codex candidate (PNG data URL) as the pattern. */
  putTileMotionPattern(target: StageTarget, draftHash: string, png: string): Promise<StageResult>
  /** M41: Codex pattern candidates (M37 흐르는 그림 무늬 요청). */
  requestTileMotionPattern(target: StageTarget, draftHash: string, prompt: string): Promise<LayerPictureResult>
  readTilesetQuarterSides(target: { root: string; assetId: string }): Promise<TilesetQuarterSidesView>
  /** null clears the style; the thickness always comes from the linked game. */
  setTilesetQuarterSides(target: { root: string; assetId: string }, value: QuarterSides | null): Promise<{ ok: true } | { ok: false; error: string }>
  /** M41: turns 「움직임: 흐르는 물」 on or off in a tileset's request (adds or takes away 06). */
  setTilesetMotion(target: { root: string; assetId: string }, on: boolean): Promise<{ ok: true } | { ok: false; error: string }>
  /** W160: gives a prop a state picture (a copy of the present look, or a PNG of the canvas's size) or takes one away. */
  setPropState(target: { root: string; assetId: string }, state: PropState, picture: 'present' | 'undoPng' | PropColorChoice | null,
    seenHash: string | null): Promise<{ ok: true; preview?: PropColorPreview; removedLast?: boolean } | { ok: false; error: string }>
  /** W214: the item's newest confirmed 마무리, to make a prop of its own from it. */
  itemForProp(target: { root: string; assetId: string }): Promise<{ ok: true; item: ItemForProp } | { ok: false; error: string }>
  propFromItem(target: { root: string; assetId: string }, choice: { version: number; name: string; tileSize: number }):
    Promise<{ ok: true; assetId: string; stageId: string } | { ok: false; error: string }>
  /** W231: 컷 그림 이펙트의 프레임 작업본을 역할별 레이어로 나눈 새 레이어 이펙트. 원래 이펙트는 그대로입니다. */
  effectRoleLayers(target: { root: string; assetId: string }, choice: { name: string; rules: RoleRules; roles: EffectRole[]; draftHash: string }):
    Promise<{ ok: true; assetId: string; stageId: string } | { ok: false; error: string }>
  /** M6a. Undoes the draft's newest edit when it changed only the finishing values (05 has no editor to undo in). */
  undoFinish(target: StageTarget, draftHash: string): Promise<StageResult>
  editLayerHistory(target: StageTarget, action: { type: 'undo' | 'redo'; id: string; hash: string }): Promise<StageResult>
  /** M37 (m37-layers.md 3-5): 레이어 편집 saves the whole layer document as one undoable edit with its reason. */
  /** W209: changes parts of a UI set as one undoable edit, or goes one edit back or forward. */
  editUi(target: StageTarget, action: UiAction): Promise<StageResult>
  setLayered(target: StageTarget, seenHash: string, next: LayeredDoc, reason: string): Promise<StageResult>
  /** M33b. 이펙트 04 프레임의 컷 시간을 한 편집으로 바꿉니다(시간 막대의 「시간 저장」). */
  prepareEffectWorkspace(target: StageTarget): Promise<StageResult>
  setEffectCutMark(target: StageTarget, frameId: string, mark: keyof EffectCutMarks, on: boolean, draftHash: string): Promise<StageResult>
  turnEffectCut(target: StageTarget, frameId: string, draftHash: string): Promise<StageResult>
  shrinkEffectCuts(target: StageTarget, count: number, draftHash: string): Promise<StageResult>
  setCutDurations(target: StageTarget, durations: Record<string, number>, draftHash: string): Promise<StageResult>
  /** Called when a stage changed elsewhere (a run, the editor, the CLI). Returns an unsubscribe function. */
  onStageChanged(listener: (stage: StageView) => void): () => void
  /** Called once after every stage of a changed asset was told of, for a screen that reads the asset again (W211). */
  onStageListChanged(listener: (target: Omit<StageTarget, 'stageId'>) => void): () => void
  passRigLook(target: StageTarget, request: PassRigLookRequest): Promise<StageResult>
  /** W60l: which of 모형, 관절, 부위 「뒤 단계 이어서 다시 만들기」 would make again now. */
  rigChainBehind(target: { root: string; assetId: string }): Promise<RigChainStage[]>
  /** W60l 「뒤 단계 이어서 다시 만들기」. */
  runRigChain(request: RigChainRequest): Promise<RigChainRunResult>
  /** W56b 05: 「무기 더하기」 (add) or 「무기 빼기」 on the draft the person saw. */
  swapReferenceLimbs(target: StageTarget, request: { documentHash: string; chain: string }): Promise<StageResult>
  setRigWeapon(target: StageTarget, request: { documentHash: string; add: boolean }): Promise<StageResult>
  /** Gives the asset a direction set, which adds 07 to its stages. */
  addDirections(target: { root: string; assetId: string }, set: DirectionSetName): Promise<{ ok: true } | { ok: false; error: string }>
  /** M12c: `body` is the plan a character without a part rig chose for its 모형. */
  addMannequin(target: { root: string; assetId: string }, body?: { id: string; version: number }): Promise<{ ok: true } | { ok: false; error: string }>
  /** M12c: gives a character drawn without a part rig 05 and 06 on its 모형's body. */
  addPartRig(target: { root: string; assetId: string }): Promise<{ ok: true } | { ok: false; error: string }>
  /** M19: the asset's check settings for the settings list. */
  checkSettings(target: { root: string; assetId: string }): Promise<{ ok: true; view: CheckSettingsView } | { ok: false; error: string }>
  /** M19: replaces the asset's keys turned off (unknown keys already in the file stay). Stages change after it. */
  setCheckSettings(target: { root: string; assetId: string }, off: string[]): Promise<{ ok: true; view: CheckSettingsView } | { ok: false; error: string }>
  /** M19: the library default new assets start from (keys off in effect), or null when the library has none. */
  libraryCheckDefaults(root: string): Promise<{ ok: true; off: string[] | null } | { ok: false; error: string }>
  /** M19: the library default new assets start from; null removes it. */
  setLibraryCheckDefaults(root: string, off: string[] | null): Promise<{ ok: true } | { ok: false; error: string }>
}

export type TilePreviewResult = { ok: true; image: string; runs: [number, number, number][]; checked: boolean } | { ok: false; error: string }

export type TilePaletteReview = {
  ok: true; before: string; after: string; width: number; height: number; tileSize: number
  palette: string[]; changes: { source: string; target: string; cells: number }[]; suggestions: string[]
  projection: { message: string; x: number; y: number; width: number; height: number } | null
}

export type TilePalettePreview = TilePaletteReview | { ok: true; skipped: true } | { ok: false; error: string }

export const STAGE_IPC = {
  characterTodos: 'stages:character-todos',
  rebuildTileset: 'stages:rebuild-tileset',
  resizePropCanvas: 'stages:resize-prop-canvas',
  characterTodosChanged: 'stages:character-todos-changed',
  list: 'stages:list',
  outline: 'stages:outline',
  finish: 'stages:asset-finish',
  open: 'stages:open',
  read: 'stages:read',
  designReference: 'stages:design-reference',
  designReferenceChanged: 'stages:design-reference-changed',
  pickCandidate: 'stages:pick-candidate',
  addDesignRender: 'stages:add-design-render',
  addErasedCandidate: 'stages:add-erased-candidate',
  confirm: 'stages:confirm',
  skipClean: 'stages:skip-clean',
  chooseUpstream: 'stages:choose-upstream',
  stopHoldingItem: 'stages:stop-holding-item',
  setFinish: 'stages:set-finish',
  setTileMotion: 'stages:set-tile-motion',
  takeTileMotionMaterial: 'stages:take-tile-motion-material',
  putTileMotionPattern: 'stages:put-tile-motion-pattern',
  requestTileMotionPattern: 'stages:request-tile-motion-pattern',
  setTilesetMotion: 'stages:set-tileset-motion',
  setPropState: 'stages:set-prop-state',
  itemForProp: 'stages:item-for-prop',
  propFromItem: 'stages:prop-from-item',
  effectRoleLayers: 'stages:effect-role-layers',
  readTilesetQuarterSides: 'stages:read-tileset-quarter-sides',
  setTilesetQuarterSides: 'stages:set-tileset-quarter-sides',
  addTileVariant: 'stages:add-tile-variant',
  removeTileVariant: 'stages:remove-tile-variant',
  previewTilePalette: 'stages:preview-tile-palette',
  previewTileTransform: 'stages:preview-tile-transform',
  transformTile: 'stages:transform-tile',
  readPendingTiles: 'stages:read-pending-tiles',
  savePendingTiles: 'stages:save-pending-tiles',
  readTileWorkspace: 'stages:tile-workspace',
  editTileWorkspace: 'stages:edit-tile-workspace',
  confirmPendingClose: 'stages:confirm-pending-close',
  readTestMap: 'stages:read-test-map',
  readTestMapAreaReview: 'stages:read-test-map-area-review',
  putTestMapAreaPng: 'stages:put-test-map-area-png',
  readTestMapAreaPngs: 'stages:read-test-map-area-pngs',
  saveTestMap: 'stages:save-test-map',
  listTestMapUnderlays: 'stages:list-test-map-underlays',
  readEdgeShape: 'stages:read-edge-shape',
  saveEdgeShape: 'stages:save-edge-shape',
  readEdgeAsk: 'stages:read-edge-ask',
  saveEdgePrep: 'stages:save-edge-prep',
  askEdge: 'stages:ask-edge',
  takeEdgeAppShape: 'stages:take-edge-app-shape',
  dropEdgeResult: 'stages:drop-edge-result',
  checkEdgeResult: 'stages:check-edge-result',
  fixEdgeResult: 'stages:fix-edge-result',
  restoreEdgeResult: 'stages:restore-edge-result',
  acceptEdgeResult: 'stages:accept-edge-result',
  readEdgeReceived: 'stages:read-edge-received',
  readBaseMap: 'stages:read-base-map',
  saveBaseMap: 'stages:save-base-map',
  importBaseDeco: 'stages:import-base-deco',
  requestLayerPictures: 'stages:request-layer-pictures',
  cancelLayerPictures: 'stages:cancel-layer-pictures',
  layerPictureHistory: 'stages:layer-picture-history',
  putLayerImage: 'stages:put-layer-image',
  resizeLayerPicture: 'stages:resize-layer-picture',
  undoFinish: 'stages:undo-finish',
  setLayered: 'stages:set-layered',
  editLayerHistory: 'stages:edit-layer-history',
  editUi: 'stages:edit-ui',
  prepareEffectWorkspace: 'stages:prepare-effect-workspace',
  setEffectCutMark: 'stages:set-effect-cut-mark',
  turnEffectCut: 'stages:turn-effect-cut',
  shrinkEffectCuts: 'stages:shrink-effect-cuts',
  setCutDurations: 'stages:set-cut-durations',
  checkSettings: 'stages:check-settings',
  setCheckSettings: 'stages:set-check-settings',
  libraryCheckDefaults: 'stages:library-check-defaults',
  setLibraryCheckDefaults: 'stages:set-library-check-defaults',
  changed: 'stages:changed',
  listChanged: 'stages:list-changed'
} as const

export interface PassRigLookRequest {
  documentHash: string
  checkId: string
  reason: string
}

export const PASS_RIG_LOOK_IPC = 'stages:pass-rig-look'
export const SWAP_REFERENCE_LIMBS_IPC = 'stages:swap-reference-limbs'
export const RIG_WEAPON_IPC = 'stages:rig-weapon'
export const ADD_DIRECTIONS_IPC = 'stages:add-directions'
export const ADD_MANNEQUIN_IPC = 'stages:add-mannequin'
export const ADD_PART_RIG_IPC = 'stages:add-part-rig'

/** W65: one word for a check's state, the same on the stage screen and in the 모형 editor. */
export function checkStateWord(check: Pick<StageCheck, 'ok' | 'level'>): string {
  return check.ok ? '통과' : check.level === 'block' ? '확정 막음' : '알림'
}

// ── W79 디자인 고르기: 남길 특징, 다시 그리기, 화풍 ─────────────────

/** A 남길 특징 kept for one 시안. `box` is normalized (0–1) on the 시안 picture. `added`: drawn by the person. */
export interface DesignFeature extends StyleFeature {
  added?: true
}

/** One 다시 그리기 that came back and waits for 받기 or 버리기, or ended without a picture to take. */
export type DesignRedrawOutcome =
  | { state: 'improved'; original: string; generationNotice?: string }
  | { state: 'ready'; original: string; fitted: string; fittedHash: string; width: number; height: number; colors: number; outside: number | null }
  | { state: 'draw-failed'; error: string }
  | { state: 'fit-failed'; original: string; error: string }
  | { state: 'canceled' }

/** The fixed 화풍 판 a 시안 (or the asset) was asked with, as the screen shows it. */
export interface DesignStyleSeen {
  snapshotId: string
  styleId: string
  version: number
  name: string
  /** The library no longer has that exact 판. */
  missing: boolean
  /** 대표 그림 of the fixed copy (data URLs). */
  images: { hash: string; name: string; src: string }[]
}

interface PixelizationPictures {
  warnings?: string[]
  picture?: string
  source: string
  sourceHash: string
  sourceKind?: PixelizationRequest['source']
  resultFacts?: { outside: number | null; height: number | null; bottomRow: number | null }
  /** The shrunk picture the AI touched up; none for one drawn on the grid (W174). */
  draft?: string
  result: string
  resultHash: string
  draftMethod?: PixelizationDraftMethod
  /** W90 토리 ⑤: how this very source was put on this result; absent for results kept before it was saved. */
  fit?: PixelizationFit
}

/**
 * The source's kept body (`source`, in the source picture's cells) and where the conversion put it (`result`, in the
 * result's cells), with both pictures' sizes: 밀어 보기 draws the source on the result's cells with it.
 */
export interface PixelizationFit {
  source: { x: number; y: number; width: number; height: number }
  result: { x: number; y: number; width: number; height: number }
  sourceSize: { width: number; height: number }
  resultSize: { width: number; height: number }
}

interface PixelizationResult {
  generationNotice?: string
  runId: string
  at: string
  targetSize: PixelizationTargetSize
}

export interface DesignPixelizationView {
  running: {
    runId: string
    startedAt: string
    phaseAt: string
    phase: 'draft' | 'ai' | 'codex'
    tool?: RunTool
    lastResponseAt?: number
    engine?: PixelizationDisplay['engine']
    generationNotice?: string
    progress?: string
    targetSize: PixelizationTargetSize
  } | null
  last: (PixelizationResult & (
    | ({ state: 'ready' } & PixelizationPictures)
    | { state: 'failed'; error: string }
    | { state: 'canceled' }
  )) | null
  received: (PixelizationResult & PixelizationPictures) | null
  previous?: (PixelizationResult & PixelizationPictures) | null
}

export interface DesignCandidateRedraw {
  /** 자세 · 자유 or 자세 · 마네킹, read from the 시안 request record (old or hand-made 시안: free). */
  pose: 'free' | 'mannequin'
  /** The 화풍 판 the 시안 was asked with, or null (화풍 없음). */
  style: DesignStyleSeen | null
  /** 리뷰 12: the 시안 request record or its 화풍 사본 cannot be read (다시 그리기 off; not the same as 화풍 없음). */
  styleUnreadable: boolean
  /** null until 제안 받기 answered or the person added one. */
  features: DesignFeature[] | null
  /** 빠짐: taken out, kept to 되살리기. */
  removed: DesignFeature[]
  running: { runId: string; startedAt: string } | null
  /** The newest 다시 그리기 not yet taken or thrown away. */
  last: ({ runId: string; at: string } & DesignRedrawOutcome) | null
  /** The 다시 그린 안 taken with 받기. */
  received: { runId: string; at: string; original: string; fitted: string; fittedHash: string; width: number; height: number; colors: number; outside: number | null } | null
  improved: { runId: string; at: string; src: string; hash: string } | null
  pixelization: DesignPixelizationView
  /** Why the 시안 cannot go to 손질 as it is (bigger than the canvas, colours outside the palette), or null when it can. */
  asIsWhy: string | null
  /** The 시안 is a big drawing, not one drawn in cells: 픽셀화 is its only way, so 「이 그림 그대로 · 손질로」 is not shown at all. */
  bigDrawing?: true
  /** 쓸 그림 for 확정. */
  use: 'preview' | 'redraw'
}

export interface DesignRedrawView {
  /** The asset's own request: its fixed 화풍 판, or null when it has none. */
  style: (DesignStyleSeen & { newer: { version: number; changes: string[]; image: string | null } | null }) | null
  /** The palette the asset converts to (fixed colors), or null when 02 picks one. */
  palette: { name: string | null; colors: string[] } | null
  pixelizationDefaults: PixelizationTargetSize | null
  pixelSizeGame: PixelSizeGame | null
  candidates: Record<string, DesignCandidateRedraw>
  /** The accepted image the design version handed to the next stage, keyed by design version number. */
  confirmed: Record<string, { candidateId: string; runId: string; src: string; width: number; height: number }>
}

export type DesignRedrawAction =
  | { kind: 'features'; candidateId: string; features: DesignFeature[]; removed: DesignFeature[] }
  | { kind: 'start'; candidateId: string; runId: string }
  | { kind: 'finish'; candidateId: string; runId: string; result: StyleRedrawResult }
  | { kind: 'stop'; candidateId: string; runId: string }
  | { kind: 'decide'; candidateId: string; runId: string; take: boolean }
  | { kind: 'decide-pixelization'; candidateId: string; runId: string; take: boolean }
  | { kind: 'use'; candidateId: string; use: 'preview' | 'redraw' }
  /** 새 판으로 다시 / 다른 화풍 고르기: the request now asks with this exact 판 (the 시안 request is sent after). */
  | { kind: 'restyle'; styleRef: StyleRef }

export interface KindDesignTake { candidateId: string; runId: string }

export interface AixelDesignRedrawApi {
  read(target: StageTarget): Promise<TaskResponse<DesignRedrawView>>
  act(target: StageTarget, action: DesignRedrawAction): Promise<TaskResponse<DesignRedrawView>>
}

export const DESIGN_REDRAW_IPC = {
  read: 'stages:design-redraw-read',
  act: 'stages:design-redraw-act'
} as const
