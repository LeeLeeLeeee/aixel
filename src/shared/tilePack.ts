import { terrainDrawLimit, type TerrainPictureRule } from './terrainDetail'

interface TilePackPart {
  id: string
  name: string
  rule?: TerrainPictureRule
}

const piece = (id: string, name: string, place: 'top' | 'bottom' | 'inside', width: number, chance: number): TilePackPart =>
  ({ id, name, rule: { place, cells: [width, 1], offset: [0, 0], chance } })

export const TILE_PACK_BASES: readonly TilePackPart[] = [1, 2, 3, 4].map((n) => ({ id: `base-${n}`, name: `바탕 ${n}` }))
export const TILE_PACK_DETAILS: readonly TilePackPart[] = [
  { id: 'near', name: '경계 가까운 속', rule: { place: 'near', weight: 1 } },
  { id: 'deep', name: '깊은 속', rule: { place: 'deep', weight: 1 } },
  piece('surface-1', '표면 1칸', 'top', 1, 100),
  piece('surface-2', '표면 2칸', 'top', 2, 100),
  piece('surface-3', '표면 3칸', 'top', 3, 100),
  piece('inside-1', '속 1칸', 'inside', 1, 80),
  piece('inside-2', '속 2칸', 'inside', 2, 85),
  piece('inside-3', '속 3칸', 'inside', 3, 85),
  piece('trim-2', '표면 띠 2칸', 'top', 2, 100),
  piece('trim-3', '표면 띠 3칸', 'top', 3, 100),
  { id: 'decoration', name: '아랫면 장식', rule: { place: 'bottom', cells: [1, 1], offset: [0, 0], chance: 14 } }
]
export const TILE_PACK_PARTS = [...TILE_PACK_BASES, ...TILE_PACK_DETAILS]
export const tilePackLimit = (part: TilePackPart, size: number): [number, number] =>
  part.rule && 'cells' in part.rule ? [terrainDrawLimit(part.rule.cells[0], size), terrainDrawLimit(part.rule.cells[1], size)] : [size, size]

/** The material workspace's fixed room fragment. Coordinates are on the game's cell grid. */
export const TILE_PACK_ROOM = { cols: 12, rows: 9 }
export const TILE_PACK_ROOM_PARTS: [id: string, x: number, y: number, cells?: number][] = [
  ['surface-1', 0, 5], ['trim-3', 1, 5], ['surface-2', 4, 5], ['surface-3', 6, 5], ['trim-2', 9, 5], ['surface-1', 11, 5],
  ['inside-2', 0, 6], ['inside-3', 3, 6], ['inside-1', 7, 6], ['inside-3', 9, 6],
  ['inside-3', 1, 7], ['inside-2', 6, 7], ['inside-1', 10, 7],
  ['surface-2', 1, 2, 2], ['trim-2', 3, 2, 2], ['surface-1', 5, 2, 1],
  ['surface-3', 8, 3, 3], ['decoration', 2, 3], ['decoration', 9, 4]
]

export const tilePackRoomBase = (x: number, y: number): string =>
  y >= 8 ? 'deep' : y >= 6 ? 'near' : `base-${(x * 3 + y * 5 + Math.floor(x / 3)) % 4 + 1}`
