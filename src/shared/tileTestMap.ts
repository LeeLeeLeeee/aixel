/**
 * W82 T1: the 시험 맵 of a 16-piece (dual grid) tileset. Plain data and pure rules only: the window paints with them and
 * the main process saves what the window sends after checking it with them.
 *
 * A map is cols × rows 게임 칸, each holding one of the two materials (1 = 위 재질, 0 = 아래 재질). The pieces sit on the
 * half-cell shifted layer: piece (x, y), x in 0..cols and y in 0..rows, reads the four cells around the corner it
 * covers — top-left (x-1, y-1) = 1, top-right (x, y-1) = 2, bottom-right (x, y) = 4, bottom-left (x-1, y) = 8 — and its
 * number is the sum of the bits whose cell holds the upper material. The same bits as resources/rules/tilesetRules.json
 * `corners` (python tileset_geometry.mask_at) and game-workbench `roomGround.ts`; past the map's edge a cell repeats the
 * nearest edge cell, as roomGround.ts does.
 */

import { parseQuarterSides, type QuarterSides } from './quarterSides'
import { edgeShape, type TileEdgeValues } from './tileEdgeShape'
import { tilesetJoinsShape, type TilesetSettings } from './tileKinds'

export const TEST_MAP_MIN = 1
export const TEST_MAP_MAX = 40
export const TEST_MAP_START = { cols: 16, rows: 10 } as const
/** Steps kept for 되돌리기 (one drag = one step). */
export const TEST_MAP_HISTORY = 50

export interface TestMapCells {
  cols: number
  rows: number
  /** Row-major, one character per cell: '1' 위 재질, '0' 아래 재질. */
  cells: string
}

export interface TestMapRect { x: number; y: number; width: number; height: number }

export interface TestMapAreaPng { hash: string; ext: 'png' }

export interface SavedTestMapArea {
  id: string
  number: number
  rect: TestMapRect
  map: TestMapCells
  tileSize: number
  quarter: boolean
  swaps: Record<string, number>
  sides?: { thickness: number; style: QuarterSides }
  underlay: { kind: 'none' | 'checker' } | { kind: 'color'; color: string } | { kind: 'material'; picture: TestMapAreaPng }
  before: TestMapAreaPng
}

interface TestMapSnapshot extends TestMapCells {
  savedAreas?: SavedTestMapArea[]
}

export interface TestMapFile extends TestMapSnapshot {
  schemaVersion: 1
  /** Goes up by one on every save; a save made from an older revision is refused. */
  revision: number
  undo: TestMapSnapshot[]
  redo: TestMapSnapshot[]
}

/** One of the two materials as the map paints it. */
export interface TestMapSide {
  name: string
  color: string
  empty?: true
  /** The material's first tile, when it is a material asset with a confirmed version. */
  picture: string | null
}

export const STALE_TEST_MAP_AREAS = '확정하려던 사이 모아 둔 자리가 바뀌었습니다.'
export interface TestMapAreaReview {
  revision: number
  areas: SavedTestMapArea[]
  draftHash: string | null
  pieces: string[] | null
}

export interface TestMapView {
  map: TestMapFile
  tileSize: number
  /** W83 qmap: diamond cells and pieces (쿼터뷰). */
  quarter: boolean
  upper: TestMapSide
  lower: TestMapSide
  /** The 16 pieces by number (data URLs), when the tileset's 마무리 has them; null before. */
  pieces: string[] | null
  /** Where `pieces` come from, said in words (「마무리 작업본」, 「마무리 3판」). */
  piecesFrom: string | null
  /** W83 E1fix: the saved 경계 모양 (values and 붓 고침) the two-colour map is drawn with; null = the straight shape. */
  edge: TestMapEdge | null
}

export type TestMapEdge = { values: TileEdgeValues; brush: Record<string, string> }

/** W84: a confirmed material (one tile of the tileset's size) that can be laid under the 빈 곳 of a 시험 맵, to look only. */
export interface TestMapUnderlayMaterial {
  assetId: string
  name: string
  version: number
  /** The material's first tile (data URL). */
  picture: string
}

export type TestMapGrow = 'right-down' | 'left-down' | 'right-up' | 'left-up'
export const TEST_MAP_GROW_LABELS: Readonly<Record<TestMapGrow, string>> = {
  'right-down': '오른쪽 · 아래', 'left-down': '왼쪽 · 아래', 'right-up': '오른쪽 · 위', 'left-up': '왼쪽 · 위'
}

/** Corner bits of a piece: [dx, dy, bit] from the piece's corner, the same order as `corners` in tilesetRules.json. */
export const TEST_MAP_CORNERS: readonly (readonly [number, number, number])[] = [[-1, -1, 1], [0, -1, 2], [0, 0, 4], [-1, 0, 8]]

export function emptyTestMap(cols: number = TEST_MAP_START.cols, rows: number = TEST_MAP_START.rows): TestMapFile {
  return { schemaVersion: 1, revision: 0, cols, rows, cells: '0'.repeat(cols * rows), undo: [], redo: [] }
}

export function testMapSizeProblem(cols: number, rows: number): string | null {
  const ok = (n: number) => Number.isInteger(n) && n >= TEST_MAP_MIN && n <= TEST_MAP_MAX
  return ok(cols) && ok(rows) ? null : `시험 맵은 가로·세로 ${TEST_MAP_MIN}~${TEST_MAP_MAX}칸입니다.`
}

export function testMapCellsProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object') return '시험 맵 칸을 읽을 수 없습니다.'
  const { cols, rows, cells } = value as Partial<TestMapCells>
  if (typeof cols !== 'number' || typeof rows !== 'number') return '시험 맵 크기를 읽을 수 없습니다.'
  const size = testMapSizeProblem(cols, rows)
  if (size) return size
  if (typeof cells !== 'string' || cells.length !== cols * rows || /[^01]/.test(cells)) return '시험 맵 칸이 크기와 맞지 않습니다.'
  return null
}

/** The cell at (x, y), past the edge the nearest edge cell. */
export function testMapCell(map: TestMapCells, x: number, y: number): number {
  const cx = Math.min(map.cols - 1, Math.max(0, x))
  const cy = Math.min(map.rows - 1, Math.max(0, y))
  return map.cells.charCodeAt(cy * map.cols + cx) === 49 ? 1 : 0
}

/** The number (0–15) of piece (x, y) on the half-cell shifted layer, x in 0..cols, y in 0..rows. */
export function testMapPiece(map: TestMapCells, x: number, y: number): number {
  let mask = 0
  for (const [dx, dy, bit] of TEST_MAP_CORNERS) if (testMapCell(map, x + dx, y + dy)) mask |= bit
  return mask
}

/** How many times each of the 16 pieces shows on the map (the (cols+1) × (rows+1) shifted layer). */
export function testMapUses(map: TestMapCells): number[] {
  const uses = Array<number>(16).fill(0)
  for (let y = 0; y <= map.rows; y++) for (let x = 0; x <= map.cols; x++) uses[testMapPiece(map, x, y)]++
  return uses
}

/** Where piece `number` shows: the shifted-layer corners (x, y). */
export function testMapPlaces(map: TestMapCells, number: number): { x: number; y: number }[] {
  const places: { x: number; y: number }[] = []
  for (let y = 0; y <= map.rows; y++) for (let x = 0; x <= map.cols; x++) if (testMapPiece(map, x, y) === number) places.push({ x, y })
  return places
}

export function testMapUpperCount(map: TestMapCells): number {
  let count = 0
  for (let i = 0; i < map.cells.length; i++) if (map.cells.charCodeAt(i) === 49) count++
  return count
}

/**
 * Where piece `mask`'s upper material belongs, size × size, 1 = upper. Python `kinds_tileset.tile_shape` for a
 * top-down 16-piece tileset: without `edge`, each corner's weight is bilinear from its corner and a pixel is upper at
 * weight ≥ 0.5; with it, the tileset's 경계 모양 (W83 E1, `tileEdgeShape.ts`) and the piece's 붓 고침.
 */
export function testMapShape(mask: number, size: number, edge?: TestMapEdge | null): Uint8Array {
  return edgeShape(mask, { width: size, height: size, quarter: false }, edge?.values ?? null, edge?.brush[String(mask)])
}

/** The cells a 연결 채우기 at (x, y) turns to `value`: the 4-connected run of cells holding the clicked cell's material. */
export function testMapFill(map: TestMapCells, x: number, y: number, value: 0 | 1): number[] {
  if (x < 0 || y < 0 || x >= map.cols || y >= map.rows) return []
  const start = y * map.cols + x
  const from = map.cells[start]
  if (from === String(value)) return []
  const seen = new Uint8Array(map.cells.length)
  const out: number[] = []
  const stack = [start]
  seen[start] = 1
  while (stack.length) {
    const i = stack.pop()!
    out.push(i)
    const cx = i % map.cols, cy = (i - cx) / map.cols
    for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
      if (nx < 0 || ny < 0 || nx >= map.cols || ny >= map.rows) continue
      const n = ny * map.cols + nx
      if (seen[n] || map.cells[n] !== from) continue
      seen[n] = 1
      stack.push(n)
    }
  }
  return out.sort((a, b) => a - b)
}

/** The cells a square brush of `size` cells covers when its top-left sits at the cell under the pointer. */
export function testMapBrush(map: TestMapCells, x: number, y: number, size: number): number[] {
  const out: number[] = []
  for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
    const cx = x + dx, cy = y + dy
    if (cx >= 0 && cy >= 0 && cx < map.cols && cy < map.rows) out.push(cy * map.cols + cx)
  }
  return out
}

export function testMapWith(map: TestMapCells, cells: readonly number[], value: 0 | 1): TestMapCells {
  if (!cells.length) return map
  const chars = map.cells.split('')
  for (const i of cells) chars[i] = String(value)
  return { cols: map.cols, rows: map.rows, cells: chars.join('') }
}

function growOffset(grow: TestMapGrow, from: number, to: number, axis: 'x' | 'y'): number {
  const toward = axis === 'x' ? (grow.startsWith('left') ? 'start' : 'end') : (grow.endsWith('up') ? 'start' : 'end')
  return toward === 'start' ? to - from : 0
}

/** The map at a new size: kept cells stay where `grow` says, new cells are the lower material. */
export function testMapResize(map: TestMapCells, cols: number, rows: number, grow: TestMapGrow): TestMapCells {
  const ox = growOffset(grow, map.cols, cols, 'x'), oy = growOffset(grow, map.rows, rows, 'y')
  const chars = Array<string>(cols * rows).fill('0')
  for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) {
    const nx = x + ox, ny = y + oy
    if (nx >= 0 && ny >= 0 && nx < cols && ny < rows) chars[ny * cols + nx] = map.cells[y * map.cols + x]
  }
  return { cols, rows, cells: chars.join('') }
}

/** Upper-material cells a resize would drop (said before 「적용」). */
export function testMapLost(map: TestMapCells, cols: number, rows: number, grow: TestMapGrow): number {
  const ox = growOffset(grow, map.cols, cols, 'x'), oy = growOffset(grow, map.rows, rows, 'y')
  let lost = 0
  for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) {
    const nx = x + ox, ny = y + oy
    if ((nx < 0 || ny < 0 || nx >= cols || ny >= rows) && map.cells[y * map.cols + x] === '1') lost++
  }
  return lost
}

function snapshot({ cols, rows, cells, savedAreas }: TestMapSnapshot): TestMapSnapshot {
  return { cols, rows, cells, ...(savedAreas?.length ? { savedAreas } : {}) }
}

/** A paint, resize, collect or removal is one step in the same map history. */
export function testMapChanged(file: TestMapFile, next: TestMapCells, areas = file.savedAreas): TestMapFile {
  return { ...snapshot({ cols: next.cols, rows: next.rows, cells: next.cells }), schemaVersion: 1, revision: file.revision,
    ...(areas?.length ? { savedAreas: areas } : {}), undo: [...file.undo, snapshot(file)].slice(-TEST_MAP_HISTORY), redo: [] }
}

export function testMapUndo(file: TestMapFile): TestMapFile | null {
  const back = file.undo.at(-1)
  if (!back) return null
  return { ...snapshot(back), schemaVersion: 1, revision: file.revision, undo: file.undo.slice(0, -1), redo: [...file.redo, snapshot(file)].slice(-TEST_MAP_HISTORY) }
}

export function testMapRedo(file: TestMapFile): TestMapFile | null {
  const forward = file.redo.at(-1)
  if (!forward) return null
  return { ...snapshot(forward), schemaVersion: 1, revision: file.revision, redo: file.redo.slice(0, -1), undo: [...file.undo, snapshot(file)].slice(-TEST_MAP_HISTORY) }
}

const areaError = '모아 둔 자리를 읽을 수 없습니다.'
const whole = (n: unknown, min: number, max: number): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max

export function isTestMapAreaPng(value: unknown): value is TestMapAreaPng {
  if (!value || typeof value !== 'object') return false
  const { hash, ext } = value as Partial<TestMapAreaPng>
  return ext === 'png' && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)
}

function validArea(value: unknown): value is SavedTestMapArea {
  if (!value || typeof value !== 'object') return false
  const { id, number, rect, map, tileSize, quarter, swaps, sides, underlay, before } = value as SavedTestMapArea
  if (typeof id !== 'string' || !id || !whole(number, 1, Number.MAX_SAFE_INTEGER) || !isTestMapAreaPng(before)) return false
  if (testMapCellsProblem(map) || !rect || !whole(tileSize, 8, 64) || typeof quarter !== 'boolean') return false
  if (!whole(rect.x, 0, map.cols - 1) || !whole(rect.y, 0, map.rows - 1) ||
    !whole(rect.width, 1, map.cols - rect.x) || !whole(rect.height, 1, map.rows - rect.y)) return false
  if (!swaps || typeof swaps !== 'object' || Array.isArray(swaps) || !Object.entries(swaps).every(([key, piece]) => {
    const at = /^(\d+),(\d+)$/.exec(key)
    return at && whole(Number(at[1]), 0, map.cols) && whole(Number(at[2]), 0, map.rows) && whole(piece, 0, 15)
  })) return false
  if (sides !== undefined && (!quarter || !sides || !whole(sides.thickness, 0, 64) || !parseQuarterSides(sides.style))) return false
  if (underlay?.kind === 'material') return isTestMapAreaPng(underlay.picture)
  if (underlay?.kind === 'color') return typeof underlay.color === 'string' && /^#[0-9a-f]{6}$/i.test(underlay.color)
  return underlay?.kind === 'none' || underlay?.kind === 'checker'
}

function testMapSnapshotProblem(value: unknown): string | null {
  const cellProblem = testMapCellsProblem(value)
  if (cellProblem) return cellProblem
  const { savedAreas } = value as TestMapSnapshot
  if (savedAreas === undefined) return null
  if (!Array.isArray(savedAreas) || !savedAreas.every(validArea) ||
    new Set(savedAreas.map(({ id }) => id)).size !== savedAreas.length) return areaError
  return null
}

export function testMapFileProblem(value: unknown): string | null {
  if (!value || typeof value !== 'object') return '시험 맵 파일을 읽을 수 없습니다.'
  const file = value as Partial<TestMapFile>
  if (file.schemaVersion !== 1 || !Number.isSafeInteger(file.revision) || (file.revision ?? -1) < 0) return '시험 맵 파일의 판이 맞지 않습니다.'
  const own = testMapSnapshotProblem(file)
  if (own) return own
  if (!Array.isArray(file.undo) || !Array.isArray(file.redo) || file.undo.length > TEST_MAP_HISTORY || file.redo.length > TEST_MAP_HISTORY) {
    return '시험 맵 기록을 읽을 수 없습니다.'
  }
  for (const step of [...file.undo, ...file.redo]) {
    const problem = testMapSnapshotProblem(step)
    if (problem) return problem
  }
  return null
}

/** Quarter-view 맵 칠하기 belongs to the image-material workflow. */
export function hasTestMap(settings: Pick<TilesetSettings, 'layout' | 'view' | 'upper' | 'lower'>): boolean {
  return settings.layout === 16 && (settings.view !== 'quarter' || tilesetJoinsShape(settings))
}

/**
 * W83 qmap: a quarter-view map's diamonds on screen. Cell (u, v) = (x, y) of the map; its centre, and the piece corner
 * (x, y) of the half-cell layer, sit at `quarterMapPoint`. The same placement as the room renderer.
 */
export function quarterMapPoint(u: number, v: number, rows: number, tileSize: number): { x: number; y: number } {
  return { x: ((u - v) / 2 + rows / 2) * tileSize, y: (u + v) * tileSize / 4 }
}

/** The cell coordinates (not floored) under map pixel (x, y) of a quarter-view map: the inverse of `quarterMapPoint`. */
export function quarterMapCell(x: number, y: number, rows: number, tileSize: number): { u: number; v: number } {
  const horizontal = x / tileSize - rows / 2, vertical = y * 2 / tileSize
  return { u: horizontal + vertical, v: vertical - horizontal }
}

/**
 * W83 qmap: whether screens and checks go by the map. A quarter-view map counts once something is painted on it; before
 * that the screens show the 16 pieces (or the 예시 맵) as they did when quarter view had no map.
 */
export function testMapInUse(map: TestMapCells, quarter: boolean): boolean {
  return !quarter || testMapUpperCount(map) > 0
}

/** The map's picture size in pixels: square cells, or diamonds (and `thickness` px of sides below) in quarter view. */
export function testMapPixels(map: Pick<TestMapCells, 'cols' | 'rows'>, tileSize: number, quarter = false, thickness = 0): { width: number; height: number } {
  if (!quarter) return { width: map.cols * tileSize, height: map.rows * tileSize }
  const width = Math.ceil((map.cols + map.rows) * tileSize / 2)
  return { width, height: Math.ceil(width / 2) + thickness }
}
