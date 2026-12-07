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

export interface EditorView {
  root: string
  assetId: string
  assetName: string
  stageLabel: string
  width: number
  height: number
  palette: string[]
  frameId: string
  /** Set when the document has more frames than the one shown. */
  frameNote: string | null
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
  | { type: 'cells'; layerId: string; cells: EditorCell[]; reason?: string }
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
