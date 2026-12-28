import type { InputVersionRef, StageVersionRow } from './stages'

export type EditorVersion = Pick<StageVersionRow, 'version' | 'preview' | 'inputs' | 'runId' | 'committedAt' | 'documentHash'>
export type EditorInputRecord = {
  ref: InputVersionRef
  stageLabel: string
  assetName: string | null
  record: Pick<EditorVersion, 'preview' | 'runId' | 'committedAt'> | null
}
/** Editor window ↔ main process data. Plain data only. */

import type { CutEdit } from '../core/methods/pixel/cutEdits'
import type { Area } from '../core/methods/pixel/tools'
import type { DrawnCutState } from './motions'
import type { GuideChoices, GuideContext, GuideShape, PartGuideEdit, PartGuides } from './partGuides'

export type EditorLayerKind = 'pixel' | 'fx' | 'reference' | 'rig-part'

export interface EditorCell {
  x: number
  y: number
  before: string | null
  after: string | null
}

export interface EditorLayer {
  id: string
  name: string
  kind: EditorLayerKind
  /** Word shown in the layer chip: 그림, 이펙트, 밑바탕, 부위. */
  kindLabel: string
  visible: boolean
  /** Why the drawing tools cannot change this layer, or null when they can. */
  lockedWhy: string | null
  /** The person's own lock, on a drawn layer. */
  locked?: boolean
  groupId?: string
  /** Why the layer cannot be put in a group with the one under it, or taken out of its group. */
  groupDownWhy?: string | null
  leaveGroupWhy?: string | null
  /** Why it cannot be deleted, or joined with the one under it, as far as told without drawing the cuts. */
  deleteWhy?: string | null
  mergeDownWhy?: string | null
  /** Why this reference cannot be deleted, or null when it can. */
  referenceDeleteWhy: string | null
  /** Present for a reference that belongs to one cut. */
  referenceFrameId?: string
  /** A cut-scoped reference's cells for its own cut, when another cut is open for editing. */
  referenceCells?: (string | null)[]
  /** Small PNG data URLs by cut ID for the workspace timeline. */
  cutPreviews?: Record<string, string>
  /** Canvas-sized `#rrggbb` or null cells, row-major, for the frame shown. */
  cells: (string | null)[]
  dither?: number[]
}

export interface EditorHistoryRow {
  id: string
  who: string
  reason: string
  /** `3칸`, or `-` for palette and layer changes. */
  amount: string
  at: string
}

/** One cut (frame) on the timeline: its cut ID, time, the motions it is in, and its picture drawn whole. */
export interface EditorFrame {
  id: string
  durationMs: number
  tags: string[]
  /** Canvas-sized composite (what the game shows), row-major. */
  cells: (string | null)[]
  /** This cut has a part order different from the default. */
  rigOrderChanged?: boolean
}

/** A motion (frame tag) over cuts `from`–`to` (cut IDs; indexes are places in the timeline, from 0). */
export interface EditorTag {
  name: string
  from: string
  to: string
  fromIndex: number
  toIndex: number
  /** 0 = repeats forever (loop). */
  repeat: number
}

export interface EditorView {
  root: string
  assetId: string
  assetName: string
  stageLabel: string
  width: number
  height: number
  palette: string[]
  /** The cut shown and edited. */
  frameId: string
  /** Set when the document has more frames than the one shown. */
  frameNote: string | null
  /** Every cut in order. */
  frames: EditorFrame[]
  tags: EditorTag[]
  /** Whether the timeline shows: more than one cut, or a motion stage. */
  timeline: boolean
  itemAnimationLoop?: boolean
  /** W214 성공 연출 of a prop, always played once. `takeOut`: confirming the one cut left takes the confirmed cuts out. */
  propAnimation?: { takeOut: boolean }
  /** Why 「이 컷 되돌리기」 is off for the cut shown, or null when it can put the cut back. */
  restoreWhy: string | null
  /** M5, 07: `기준 e · n(컷 2) · w는 e를 뒤집음`, from the document's directions; null when it has none. */
  directionsText: string | null
  /** Bottom first, as stored. */
  layers: EditorLayer[]
  mergeVisibleWhy: string | null
  /** Groups that have layers. `mergeWhy`: why its layers cannot be joined into one. */
  groups: { id: string; name: string; mergeWhy: string | null }[]
  /** Layer ids in drawing order for the frame shown, bottom first. */
  drawOrder: string[]
  overdraw?: Record<string, { source: string; cells: number[] }[]>
  docHash: string
  motionVersions?: EditorVersion[]
  versionRestore?: { draftHash: string; pending: boolean }
  /** Newest first. */
  history: EditorHistoryRow[]
  canUndo: boolean
  canRedo: boolean
  stateText: string
  commitWhy: string | null
  /** The latest confirmed version's picture, for the before/after slider. */
  compare: { label: string; cells: (string | null)[] } | null
  /** M5: the part rig, when the asset moves by parts (meta `partRig`) and the document has a rig layer. */
  rig?: EditorRig | null
  /** M6a. Why cuts cannot be added, copied, deleted or moved (06 자세: one cut per pose), or null. */
  cutsWhy?: string | null
  /** M6a. Why the first cut cannot be drawn again (an effect's 04 프레임 keeps the 02 picture), or null. */
  firstCutWhy?: string | null
  /** M6a. Why 「동작 만들기」 is off (06 자세 and an effect's 04 프레임 send no motions), or null. */
  tagsWhy?: string | null
  /** W71: set on a drawn motion (새로 그리기 동작); left out on every other picture, old motions included. */
  drawn?: EditorDrawn | null
  /** W166: the row the feet stand on in a planned motion, the one its checks use. Left out: the lowest painted row shows. */
  footRow?: number
}

/** W71 4-2: one cut of a drawn motion: what it is made of, and the two marks over it. */
export interface EditorDrawnCut {
  state: DrawnCutState
  /** 손질함: its 「그린 컷」 picture is not the one the run (or the 기준) put there. */
  handEdited: boolean
  /** 자세가 바뀜: its pose picture is not the one it was drawn from. */
  poseChanged: boolean
}

/** W71 4-1: a drawn motion in the editor. The rig layer is the cuts' 자세 그림, kept hidden: a reference, never the result. */
export interface EditorDrawn {
  /** The rig layer (자세 그림). */
  poseLayerId: string
  /** The 「그린 컷」 pixel layer, where a person paints. */
  drawLayerId: string
  /** By cut id. */
  cuts: Record<string, EditorDrawnCut>
  /** The shown cut's 모형 picture as canvas-sized cells, with a note when the cut's pose was changed since; null when none. */
  model: { cells: (string | null)[]; note: string | null } | null
  /** Why 「모형 보기」 is off, or null. */
  modelWhy: string | null
}

export interface EditorRigShape {
  id: string
  name: string
  /** `+35.1°`, or null for the setup shape and hand-made shapes. */
  angle: string | null
  touched: boolean
  /** `컷 3, 5`, or empty when no cut uses it. */
  usedIn: string
  deleteWhy: string | null
}

export interface EditorRigPart {
  id: string
  name: string
  depth: number
  parentName: string | null
  anchor: { x: number; y: number }
  pivot: { x: number; y: number }
  /** Index in the back-to-front list. */
  order: number
  /** Position in this cut's actual draw order; null if absent. */
  frameOrder: number | null
  /** `parent`: the bone it hangs from (W81 F2b 몸 틀), null for the root. */
  turnBones: { id: string; pivot: { x: number; y: number }; disabledWhy: string | null; parent?: string | null }[]
  /** Where it sits in the shown cut, or null when the cut does not show it; `width`, `height`: its shape picture's size. */
  placed: { shapeId: string; x: number; y: number; z: number; width: number; height: number; swap?: Record<string, string> } | null
  /** Canvas-sized cells of its shape in the shown cut, hidden ones included. */
  cells: (string | null)[]
  dither?: number[]
  shapes: EditorRigShape[]
  /** W70b: how its hidden cells were filled (`규칙으로 채움 · 아직 빈 칸 3`), or null when the shape has no such record. */
  hiddenText: string | null
  ramps: string[]
}

export interface EditorRigJoint {
  kind: 'pivot' | 'end' | 'tip'
  name: string
  label: string
  x: number
  y: number
  /** U5: the bone whose pivot this point is joined to by a bone line (a pivot's parent, a chain's last bone, a tip's
   * own bone), or null for the top bone. */
  from: string | null
  weaponArm?: 'left' | 'right'
}

export interface EditorRig {
  layerId: string
  stage: 'joints' | 'parts' | 'directions' | 'motion' | 'other'
  /** The asset's meta `partRig` (biped, quadruped, custom). */
  partRig: string
  /** Tree order: parents first, children right under them. */
  parts: EditorRigPart[]
  /** W75: a body plan made of parts names its own parts (물고기 `fin_l` → 왼 가슴지느러미); absent on 사람형·네발. */
  partNames?: Record<string, string>
  directionSetup?: { review: string[]; seamCells: number }
  repairEndParts?: string[]
  guides?: PartGuides
  guidesEditable?: boolean
  guideChoices?: GuideChoices
  /** Source for the first guide before a guide set exists. */
  guideContext?: GuideContext
  guidesChanged?: boolean
  guideSlots?: string[]
  guideJoints?: Record<string, { x: number; y: number }[]>
  editedGuideHash?: string | null
  appliedGuideHash?: string | null
  /** Canvas-sized: the part that shows each cell in the shown cut. */
  owners: (string | null)[]
  joints: EditorRigJoint[]
  ramps: { name: string; colors: string[] }[]
  /** The shown cut's pose (motion stages), or null. */
  pose: { rot: Record<string, number> } | null
  /** The pinned reference pose for the motion's rest coordinates. */
  reference?: { png: string; width: number; height: number }
  /** Bones a pose turns, in skeleton order. */
  bones: string[]
  /** `컷 2, 4`, or null. */
  needsRebuild: string | null
  /** W70b 35번: the cuts still marked to build again, in cut order. */
  rebuildCuts: string[]
  /** Why 「이 자세로 다시 짓기」 is off, or null. */
  rebuildWhy: string | null
  /** M5. Why 「±15° 돌려 보기」 is off, or null. */
  turnWhy: string | null
  /** M5. Why cuts cannot be added, copied, deleted or moved here (rig motion: the plan follows cut order), or null. */
  structureWhy: string | null
}

/** M5. One picture of 「±15° 돌려 보기」: the whole figure with the chosen part turned by `deg`. */
export interface EditorTurnImage {
  deg: number
  /** `몸통 −15°`, `0° · 지금`. */
  label: string
  /** PNG data URL, canvas size, 1x. */
  src: string
}

export type EditorTurnResult = { ok: true; images: EditorTurnImage[] } | { ok: false; error: string }

export type EditorGuideAction = { type: 'rigGuide' } & (
  | { edit: PartGuideEdit; shape?: GuideShape }
  | { edit: { kind: 'order'; id: string; delta: 1 | -1 }; shape?: never }
)

export type EditorAction =
  | { type: 'cells'; layerId: string; cells: EditorCell[]; reason?: string; frameId?: string; dither?: true; effectWorkspaceHash?: string }
  | { type: 'selectFrame'; frameId: string }
  | { type: 'addFrame'; after: string }
  | { type: 'duplicateFrame'; frameId: string }
  | { type: 'appendReturnCuts'; name: string }
  | { type: 'deleteFrame'; frameId: string }
  | { type: 'moveFrame'; frameId: string; toIndex: number }
  | { type: 'translateFrame'; frameId: string; dx: number; dy: number; expectedHash: string }
  | { type: 'setDuration'; frameId: string; checkedIds?: readonly string[]; ms: number; expectedHash?: string; afterOwnEdit?: true }
  | { type: 'setItemAnimationLoop'; loop: boolean }
  | { type: 'restoreFrame'; frameId: string }
  | { type: 'addTag'; name: string; from: string; to: string; repeat: number }
  | { type: 'editTag'; name: string; next: { name: string; from: string; to: string; repeat: number } }
  | { type: 'deleteTag'; name: string }
  | { type: 'addColor'; color: string }
  | { type: 'editColor'; from: string; to: string }
  /** `fresh`: the name typed right after the layer was made, undone together with that. */
  | { type: 'renameLayer'; layerId: string; name: string; fresh?: true }
  | { type: 'deleteReference'; layerId: string }
  | { type: 'setLayerVisible'; layerId: string; visible: boolean }
  | { type: 'moveLayer'; layerId: string; delta: 1 | -1 }
  | { type: 'addLayer'; kind: 'pixel' | 'fx'; name: string }
  | { type: 'setLayerLocked'; layerId: string; locked: boolean }
  | { type: 'duplicateLayer' | 'deleteLayer' | 'mergeDown'; layerId: string }
  | { type: 'mergeVisible' }
  /** The chosen cells of each cut as one new layer in front; `keep` leaves them on the layer too. */
  | { type: 'cellsToLayer'; layerId: string; cuts: { frameId: string; cells: { x: number; y: number }[] }[]; keep: boolean; expectedHash?: string }
  | { type: 'groupDown' | 'leaveGroup'; layerId: string }
  | { type: 'ungroup' | 'mergeGroup'; groupId: string }
  | { type: 'renameGroup'; groupId: string; name: string }
  | { type: 'setGroupVisible'; groupId: string; visible: boolean }
  | { type: 'setGroupLocked'; groupId: string; locked: boolean }
  | { type: 'moveGroup'; groupId: string; delta: 1 | -1 }
  /** Copies a part of the drawer in front, its top-left cell at `x`, `y`; `picture` counts from 0. */
  | { type: 'insertPart'; partId: string; x: number; y: number; cuts: { frameId: string; picture: number }[]; colors: 'add' | 'match'; /** 바꿔 끼우기: the part takes this layer's place. */ replaces?: string }
  /** One edit on these layers in these cuts: all of it or none, undone in one step. */
  | { type: 'editCuts'; layerIds: string[]; frameIds: string[]; edit: CutEdit; area?: Area }
  /** W70b 붙는 점 하나로: `both` moves a joined point (anchor and pivot on one cell); `join` puts the pivot back on the
   * anchor (「도는 점 합치기」). */
  | { type: 'rigRepairEnd'; partId: string }
  | { type: 'rigPoint'; partId: string; which: 'anchor' | 'pivot' | 'both'; before: { x: number; y: number }; after: { x: number; y: number }; join?: true }
  | { type: 'rigOrder'; partId: string; before: number; after: number }
  | { type: 'rigReorder'; frameId: string; partId: string; to: number; scope: 'frame' | 'all' }
  | { type: 'rigResetOrder'; frameId: string }
  | { type: 'rigPaint'; shapeId: string; cells: EditorCell[]; finish?: true; dither?: true }
  | { type: 'rigFence'; partId: string; shapes: GuideShape[]; includeHidden: boolean; hiddenPartIds?: string[] }
  | { type: 'rigMoveCells'; to: string; cells: { x: number; y: number; from: string }[] }
  | { type: 'rigDuplicateShape'; shapeId: string; name: string }
  | { type: 'rigDeleteShape'; shapeId: string }
  | { type: 'rigJoint'; kind: 'pivot' | 'end' | 'tip'; name: string; before: { x: number; y: number }; after: { x: number; y: number };
      mirror?: { name: string; before: { x: number; y: number }; after: { x: number; y: number } } }
  | { type: 'rigAddWeapon'; arm: NonNullable<EditorRigJoint['weaponArm']>; expectedHash: string }
  | { type: 'rigRamp'; name: string; before: string[] | null; after: string[] | null }
  | { type: 'rigPose'; frameId: string; rot: Record<string, number> }
  | { type: 'rigRebuildAll'; frameIds?: string[]; expectedHash?: string }
  | EditorGuideAction

/** The shape chosen in one cut, looked for in the others: canvas cells, none when it is not there. */
export type EditorFindResult = { ok: true; docHash: string; cuts: { frameId: string; cells: number[]; sure: boolean }[] } | { ok: false; error: string }

export type PendingPaint = EditorAction | 'undo' | 'redo'

export type EditorResult =
  /** `reasonFor` (M51): 「판 확정」 on a motion the picture review said 「아니요」 to; the review's words, and a reason is asked. */
  | { ok: true; view: EditorView; message: string | null; reasonFor?: string; addedLayerId?: string; pendingPaint?: PendingPaint[] }
  /** One line for display, with a separate diagnostic when it adds information. */
  | { ok: false; error: string; errorDetail?: string; view: EditorView | null }

export interface EditorChanged {
  target: EditorTarget & { stageId: string }
  result: Extract<EditorResult, { ok: true }>
}

export interface EditorTarget {
  root: string
  assetId: string
  /** Stage whose draft the editor opens; left out = `04-touch`. A motion stage is `motion-<id>`. */
  stageId?: string
}
