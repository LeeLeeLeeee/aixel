import { terrainDrawLimit, type TerrainPictureRule } from './terrainDetail'

interface TilePackPart {
  id: string
  name: string
  rule?: TerrainPictureRule
}

const piece = (id: string, name: string, place: 'top' | 'bottom' | 'inside', width: number, chance: number): TilePackPart =>
  ({ id, name, rule: { place, cells: [width, 1], offset: [0, 0], chance } })

export const TILE_PACK_BASES: readonly TilePackPart[] = [1, 2, 3, 4].map((n) => ({ id: `base-${n}`, name: `바탕 ${n}` }))
export const TILE_PACK_BORDER_CHECK = 'tilePackBorder'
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
const deepPieces: TilePackPart[] = [1, 2, 3].map(width => ({
  id: `deep-${width}`, name: `깊은 속 ${width}칸`,
  rule: { place: 'inside', depth: 'deep', cells: [width, 1], offset: [0, 0], chance: 100 }
}))
/** Extra depth tiles of a new continuous pack. The last deep one is a rare detail. Older packs keep their single tiles. */
export const DEPTH_VARIANTS: readonly TilePackPart[] = [
  ...['b', 'c'].map((letter, i) => ({ id: `near-${letter}`, name: `경계 가까운 속 ${i + 2}`, rule: { place: 'near', weight: 1 } as const })),
  ...['b', 'c', 'd'].map((letter, i) => ({ id: `deep-${letter}`, name: `깊은 속 ${i + 2}`, rule: { place: 'deep', weight: letter === 'd' ? 1 : 5 } as const }))
]
export const TILE_PACK_ALL_PARTS = [...TILE_PACK_PARTS, ...deepPieces, ...DEPTH_VARIANTS]
export type TilePackLayout = 'assembled' | 'continuous' | 'single-depth'
const continuousParts = [...TILE_PACK_PARTS.map(part => part.id === 'deep' ? { ...part, rule: { place: 'deep', weight: 5 } as const } : part), ...DEPTH_VARIANTS]
export function tilePackParts(layout: TilePackLayout): readonly TilePackPart[] {
  if (layout === 'single-depth') return TILE_PACK_PARTS
  if (layout === 'continuous') return continuousParts
  return [...TILE_PACK_PARTS, ...deepPieces].map(part => part.id.startsWith('inside-') && part.rule && 'cells' in part.rule
    ? { ...part, rule: { ...part.rule, chance: 100 } } : part)
}

export const deepPair = (id: string) => /^inside-[123]$/.test(id) ? id.replace('inside-', 'deep-') :
  /^deep-[123]$/.test(id) ? id.replace('deep-', 'inside-') : undefined
export const tilePackLimit = (part: TilePackPart, size: number): [number, number] =>
  part.rule && 'cells' in part.rule ? [terrainDrawLimit(part.rule.cells[0], size), terrainDrawLimit(part.rule.cells[1], size)] : [size, size]

/** The material workspace's fixed room fragment. Coordinates are on the game's cell grid. */
export const TILE_PACK_ROOM = { cols: 12, rows: 9 }
export const TILE_PACK_ROOM_PARTS: [id: string, x: number, y: number, cells?: number][] = [
  ['surface-1', 0, 5], ['trim-3', 1, 5], ['surface-2', 4, 5], ['surface-3', 6, 5], ['trim-2', 9, 5], ['surface-1', 11, 5],
  ['inside-2', 0, 6], ['inside-3', 3, 6], ['inside-1', 7, 6], ['inside-3', 9, 6],
  ['surface-2', 1, 2, 2], ['trim-2', 3, 2, 2], ['surface-1', 5, 2, 1],
  ['surface-3', 8, 3, 3], ['decoration', 2, 3], ['decoration', 9, 4]
]

/** Depth starts two rows below the surface, as in Workbench. */
export function tilePackRoomBase(x: number, y: number, varied = false): string {
  if (y < 6) return `base-${(x * 3 + y * 5 + Math.floor(x / 3)) % 4 + 1}`
  const pick = (x * 5 + y * 3 + Math.floor(x / 4)) % 7
  if (y === 6) return varied ? ['near', 'near-b', 'near-c'][pick % 3] : 'near'
  if (!varied) return 'deep'
  return (x * 7 + y * 5) % 16 === 3 ? 'deep-d' : ['deep', 'deep-b', 'deep-c'][pick % 3]
}

// Keep the stagger on long rows and use wide stones in the gaps left at their ends.
export function fittedSurfaceWidth(x: number, rowOffset: number, open: (x: number, width: number) => boolean): number {
  let left = x, right = x
  while (x - left < 4 && open(left - 1, 1)) left--
  while (right - left < 4 && open(right + 1, 1)) right++
  const span = right - left + 1
  if (open(x, 1) && span === 3) return x === left ? 3 : 0
  if (open(x, 1) && span === 4) return (x - left) % 2 === 0 ? 2 : 0
  const preferred = (col: number) => {
    const phase = ((col + rowOffset) % 5 + 5) % 5
    const width = phase === 0 ? 2 : phase === 2 ? 3 : 0
    return width && open(col, width) ? width : 0
  }
  const gap = (col: number) => open(col, 1) && ![0, 1, 2].some(offset => preferred(col - offset) > offset)
  const width = preferred(x)
  if (width) return width
  if (!gap(x)) return 0
  let start = x
  while (gap(start - 1)) start--
  let end = x
  while (gap(end + 1)) end++
  const length = end - start + 1
  if (length === 4) return (x - start) % 2 === 0 ? 2 : 0
  return x === start ? length : 0
}

export function fittedSurfaceVariant(x: number, width: number, rowOffset: number, open: (x: number, width: number) => boolean): number {
  let start = x
  while (width > 1 && fittedSurfaceWidth(start - width, rowOffset, open) === width) start -= width
  return Math.floor((start + rowOffset) / 5) + (x - start) / width
}

/** Match Workbench's side-view fitted courses with the default room seed of 1. */
export function fittedRoomParts(): typeof TILE_PACK_ROOM_PARTS {
  const pieces: typeof TILE_PACK_ROOM_PARTS = []
  const course = (start: number, end: number, y: number, role: 'surface' | 'inside' | 'deep') => {
    const covered = new Set<number>()
    for (let x = start; x < end; x++) {
      const phase = (x + y) % 5
      const open = (at: number, span: number) => at >= start && at + span <= end
      const width = role === 'surface' ? fittedSurfaceWidth(x, y, open) : phase === 0 ? 2 : phase === 2 ? 3 : 0
      if (width < 2 || x + width > end) continue
      const trim = role === 'surface' && fittedSurfaceVariant(x, width, y, open) % 2 === 1
      pieces.push([`${trim ? 'trim' : role}-${width}`, x, y, width])
      for (let col = x; col < x + width; col++) covered.add(col)
    }
    for (let x = start; x < end; x++) if (!covered.has(x)) pieces.push([`${role}-1`, x, y, 1])
  }
  for (let y = 5; y < TILE_PACK_ROOM.rows; y++) {
    course(0, TILE_PACK_ROOM.cols, y, y === 5 ? 'surface' : y === 6 ? 'inside' : 'deep')
  }
  course(1, 6, 2, 'surface')
  course(8, 11, 3, 'surface')
  pieces.push(['decoration', 2, 3], ['decoration', 9, 4])
  return pieces
}
