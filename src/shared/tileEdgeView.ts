import type { TileEdgeFile } from './tileEdgeShape'
import type { TestMapFile, TestMapSide } from './tileTestMap'

/** W83 E1: what the 경계 모양 tab reads: the saved shape (null = 앱 제시 모양, never saved), the two materials, the map. */
export interface TileEdgeView {
  file: TileEdgeFile | null
  tileSize: number
  quarter: boolean
  side: boolean
  palette: string[]
  upper: TestMapSide
  lower: TestMapSide
  /** The 맵 칠하기 map (null for quarter view, which has none). */
  map: TestMapFile | null
}
