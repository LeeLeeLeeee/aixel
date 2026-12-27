import type { RoomMotif } from './roomSample'
import type { CellPoint } from './stages'
import type { BoxWallGuides, TileKindSettings } from './tileKinds'

export interface TileWorkspaceCut {
  id: string
  motif?: RoomMotif
  preview: string
  editable: string
  /** Base64 mask for manual wall or material repair: 1 paints, 2 erases. */
  protectedRepair?: string
  width: number
  height: number
}

export interface TileWorkspaceCrop extends TileWorkspaceCropFrame {
  preview: string
}

export interface TileWorkspaceCropFrame extends CellPoint {
  width: number
  height: number
}

export interface TileWorkspacePlacement extends CellPoint {
  cut: string
}

export interface TileWorkspaceView {
  hash: string
  settings: TileKindSettings
  cuts: TileWorkspaceCut[]
  palette: string[]
  layerId: string | null
  crop: TileWorkspaceCrop | null
  referenceCrop?: TileWorkspaceCropFrame
  room: string | null
  /** W95: a box wall's 손질 guide lines (rim, foot), on the atlas. */
  guides?: BoxWallGuides
  placements: TileWorkspacePlacement[]
  /** W82 T2: a tileset's cut of each sheet index (16 or 47), from its 마무리 values; left out before them. */
  tiles?: string[]
  undo: boolean
  redo: boolean
}

export interface TileInk extends CellPoint {
  color: string
}

export type TileWorkspaceEdit =
  | { kind: 'paint'; cut: string; cells: TileInk[]; seam?: 'horizontal' | 'vertical'; repairProtected?: true }
  | { kind: 'crop'; cut: string; x: number; y: number }
  /** W82 Tkind: a material's 마무리 gets one more variant, a copy of `cut` (up to four, as the bundle allows). */
  | { kind: 'add-variant'; cut: string }
  /** W95: 04 of a box wall puts the edge lines of its broken joins back as the 정리 판 has them. */
  | { kind: 'restore-seams'; cut: string }
  | { kind: 'undo' | 'redo' }

/** One window's unresolved edits. Uses asset-relative cut IDs so the folder can move with the library. */
export interface PendingTileEdits {
  schemaVersion: 1
  id: string
  hash: string
  layout: string
  before: Record<string, string>
  waiting: TileWorkspaceEdit[]
}
