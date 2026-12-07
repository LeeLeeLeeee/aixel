/** Editor window ↔ main process data. Plain data only. */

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
  /** Word shown in the layer chip: 그림, 이펙트, 밑그림, 부위. */
  kindLabel: string
  visible: boolean
  /** Why the drawing tools cannot change this layer, or null when they can. */
  lockedWhy: string | null
  /** Canvas-sized `#rrggbb` or null cells, row-major, for the frame shown. */
  cells: (string | null)[]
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
  /** Why 「이 컷 되돌리기」 is off for the cut shown, or null when it can put the cut back. */
  restoreWhy: string | null
  /** Bottom first, as stored. */
  layers: EditorLayer[]
  /** Layer ids in drawing order for the frame shown, bottom first. */
  drawOrder: string[]
  docHash: string
  /** Newest first. */
  history: EditorHistoryRow[]
  canUndo: boolean
  canRedo: boolean
  stateText: string
  commitWhy: string | null
  /** The latest confirmed version's picture, for the before/after slider. */
  compare: { label: string; cells: (string | null)[] } | null
}

export type EditorAction =
  | { type: 'cells'; layerId: string; cells: EditorCell[]; reason?: string; frameId?: string }
  | { type: 'selectFrame'; frameId: string }
  | { type: 'addFrame'; after: string }
  | { type: 'duplicateFrame'; frameId: string }
  | { type: 'deleteFrame'; frameId: string }
  | { type: 'moveFrame'; frameId: string; toIndex: number }
  | { type: 'setDuration'; frameId: string; ms: number }
  | { type: 'restoreFrame'; frameId: string }
  | { type: 'addTag'; name: string; from: string; to: string; repeat: number }
  | { type: 'editTag'; name: string; next: { name: string; from: string; to: string; repeat: number } }
  | { type: 'deleteTag'; name: string }
  | { type: 'addColor'; color: string }
  | { type: 'editColor'; from: string; to: string }
  | { type: 'renameLayer'; layerId: string; name: string }
  | { type: 'setLayerVisible'; layerId: string; visible: boolean }
  | { type: 'moveLayer'; layerId: string; delta: 1 | -1 }
  | { type: 'addLayer'; kind: 'pixel' | 'fx'; name: string }

export type EditorResult =
  | { ok: true; view: EditorView; message: string | null }
  | { ok: false; error: string; view: EditorView | null }

export interface EditorTarget {
  root: string
  assetId: string
  /** Stage whose draft the editor opens; left out = `04-touch`. A motion stage is `motion-<id>`. */
  stageId?: string
}
