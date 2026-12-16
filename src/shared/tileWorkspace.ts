import type { CellPoint } from './stages'
import type { TileKindSettings } from './tileKinds'

export interface TileWorkspaceCut {
  id: string
  preview: string
  editable: string
  /** Base64 mask for manual wall repair: 1 paints, 2 erases. */
  protectedRepair?: string
  width: number
  height: number
}

export interface TileWorkspaceCrop extends CellPoint {
  preview: string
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
  room: string | null
  placements: TileWorkspacePlacement[]
  undo: boolean
  redo: boolean
}

export interface TileInk extends CellPoint {
  color: string
}

export type TileWorkspaceEdit =
  | { kind: 'paint'; cut: string; cells: TileInk[]; seam?: 'horizontal' | 'vertical'; repairProtected?: true }
  | { kind: 'crop'; cut: string; x: number; y: number }
  | { kind: 'undo' | 'redo' }
