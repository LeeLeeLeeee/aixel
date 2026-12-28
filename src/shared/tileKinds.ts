import type { TerrainDetail, TerrainDetailDraft } from './terrainDetail'
import topWallRules from '../../resources/rules/topWallRules.json'
import boxWallRules from '../../resources/rules/boxWallRules.json'
/**
 * M6b 약속: 재질, 타일셋, 벽 세트. Plain data only: the window, the main process, the CLI and the Python run folder
 * use these shapes. Explained in docs/contracts/m6b-kinds.md.
 *
 * These three kinds join the M6a kind registry (src/shared/kinds.ts, src/core/kinds/registry.ts). The M6a lines that
 * still name only item, prop and effect (`KindSettings`, `KindFinish`, `KindPanel`, `KindAssetJson.kind`,
 * `KindEntry.kind`, `KIND_CARDS.closedWhy`) are widened with the types here after M6a is merged (m6b-kinds.md 1-2절).
 */

import type { AssetInputChoice } from './assetInputs'
import type { PaletteRef } from './palettes'
import { wordJosa } from './korean'
import { parseQuarterSides, type QuarterSides } from './quarterSides'

// ── 종류 ───────────────────────────────────────────────────

/** The kinds M6b makes. Same ids as core `ASSET_KINDS` and shared `KindId`. */
export type TileKind = 'material' | 'tileset' | 'wall' | 'door'

export function isTileKind(kind: string): kind is TileKind {
  return kind === 'material' || kind === 'tileset' || kind === 'wall' || kind === 'door'
}

/** Same three views as props (`PropView`). A profile's `side` is `side`, `top` is `top-down`; `quarter` is picked by hand. */
export type TileView = 'side' | 'top-down' | 'quarter'

// ── 단계 이름 ──────────────────────────────────────────────

/** All three kinds run the character base line (01–04) first, then their own finishing stage. */
export const MATERIAL_FINISH_STAGE = '05-material'
export const TILESET_FINISH_STAGE = '05-tileset'
export const WALL_FINISH_STAGE = '05-wall'
/** W96 문틀 벌 (docs/contracts/w96-box-door.md). */
export const DOOR_FINISH_STAGE = '05-door'

/** M41: the moving-tile stage after 05, only on a tileset with `motion: 'scroll'` (m41-tile-motion.md 1-3). */
export const TILESET_MOTION_STAGE = '06-tile-motion'
export const TILESET_MOTION_DRAFT_CHANGED = '검사하는 동안 작업본이 바뀌었습니다. 다시 실행해 주세요.'

export const TILE_KIND_STAGE_IDS = [MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, WALL_FINISH_STAGE, DOOR_FINISH_STAGE, TILESET_MOTION_STAGE] as const
export type TileKindStageId = (typeof TILE_KIND_STAGE_IDS)[number]

export const TILE_KIND_STAGE_LABELS: Readonly<Record<TileKindStageId, string>> = {
  [MATERIAL_FINISH_STAGE]: '마무리',
  [TILESET_FINISH_STAGE]: '마무리',
  [WALL_FINISH_STAGE]: '마무리',
  [DOOR_FINISH_STAGE]: '마무리',
  [TILESET_MOTION_STAGE]: '움직임'
}

/**
 * The kind panel each finishing stage shows beside the picture (`StageDef.kindPanel`).
 * - `material`: the tile repeated by its direction (모두 3×3, 가로 3×1, 세로 1×3), variants mixed or side by side,
 *   the edge strips of the middle tile with their seam state in words.
 * - `tileset`: the assembled island (default) or the tile sheet; tile number, mask in words and neighbour state.
 * - `wall`: the sample room (high back wall, low front wall, a standing character) and the seam list.
 * - `door`: W96 the wall set's door room with the frames closed and open.
 */
export type TileKindPanel = 'material' | 'tileset' | 'wall' | 'door' | 'tile-motion'

// ── 새 에셋 요청의 종류별 설정 ─────────────────────────────

export type RepeatDirection = 'horizontal' | 'vertical' | 'both'
export const REPEAT_LABELS: Readonly<Record<RepeatDirection, string>> = { horizontal: '가로', vertical: '세로', both: '모두' }

export type MaterialEdge = 'left' | 'right' | 'top' | 'bottom'
export const MATERIAL_EDGE_LABELS: Readonly<Record<MaterialEdge, string>> = { left: '왼쪽', right: '오른쪽', top: '위쪽', bottom: '아래쪽' }

export interface MaterialSettings {
  /** One tile in pixels, 8–64. From the profile's tile size (width = height), or 16. Locked once the asset is made. */
  tileSize: number
  view: TileView
  repeat: RepeatDirection
  /** Tiles that repeat the same edges with different insides, 1–5. Cut from the 02 swatch in 05. */
  variants: number
}

/** A material's variants at most (material.json `variants`, 1–5). */
export const MATERIAL_VARIANT_LIMIT = 5

export type TilesetLayout = 16 | 47

/**
 * One side of a tileset. `asset`: a material of this library whose confirmed 05 version the tileset reads (its first
 * tile is the 01 reference, its colours join the palette and decide the mask check). The slot is `upper` or `lower`
 * (assetInputs.ts); the version is pinned in the 01 version's inputs and 앞이 바뀜 shows when the material moves.
 */
export type TilesetMaterialChoice =
  | { source: 'words'; description: string; opaque?: true }
  | { source: 'asset'; assetId: string }

export interface TilesetSettings {
  /** 8–64; even for `quarter` (diamonds meet at half tiles). */
  tileSize: number
  view: TileView
  /** 16: corner masks on a half-tile shifted layer (dual grid). 47: eight-neighbour masks for per-cell terrain. */
  layout: TilesetLayout
  /** 위 재질(땅) and 아래 재질(빈 곳). Slots are independent. Descriptions must differ. Words are 1–200 characters. */
  upper: TilesetMaterialChoice
  lower: TilesetMaterialChoice | { source: 'empty' }
  /** M41: 'scroll' adds 06-tile-motion after 05. Left out = a still tileset. */
  motion?: 'scroll'
  quarterSides?: QuarterSides
}

/** A material made from words first carries the settings of its future cover until the tileset is created. */
export interface CoverPlan extends Pick<TilesetSettings, 'tileSize' | 'view' | 'layout' | 'motion'> {
  scene?: import('./gameScene').SceneSnapshot
  journey?: 'ai-tile' | 'join-materials'
  designCount?: number
  join?: { side: 'upper' | 'lower'; other: AssetInputChoice | string }
  name: string
  request: string
  gameId: string | null
  profileVersion?: number
  palette?: PaletteRef | null
}

export type WallLayout = 6 | 10

/**
 * W95: a top-down wall set has a shape. `front` (W93 「앞면만」, also every set saved without a shape): pieces drawn by
 * the AI on a frame, front walls rising over the cell. `box` (「상자 안」): twelve one-cell pieces by four variants the
 * app composes from one repeating material (docs/contracts/w95-box-wall.md).
 */
export type TopWallShape = 'box' | 'front'
export const TOP_WALL_SHAPE_LABELS: Readonly<Record<TopWallShape, string>> = { box: '상자 안', front: '앞면만' }

export type WallSettings = {
  tileSize: number
  /** Character shown in the sample room, or null for a silhouette. */
  actor: string | null
} & (
  | { view: 'quarter'; shape?: never; height: number; layout: WallLayout }
  | { view: 'top-down'; shape?: 'front'; frontHeight: 1 | 2; capHeight?: number }
  | {
      view: 'top-down' | 'quarter'
      shape: 'box'
      variants?: number
      /** A material of this library (input slot `material`: every variant of its confirmed version) or 1–200 characters. */
      material: TilesetMaterialChoice
      /**
       * A material or tileset of this library for the sample rooms and the floor checks, or null. Not an input: 05 reads
       * its newest confirmed version when it runs, as the sample room's character.
       */
      floor: string | null
    }
)
export type FrontWallSettings = Extract<WallSettings, { frontHeight: 1 | 2 }>
export type BoxWallSettings = Extract<WallSettings, { shape: 'box' }>
export const isBoxWall = (wall: WallSettings): wall is BoxWallSettings => (wall.view === 'top-down' || wall.view === 'quarter') && wall.shape === 'box'
export const isFrontWall = (wall: WallSettings): wall is FrontWallSettings => wall.view === 'top-down' && wall.shape !== 'box'

/** W95 box wall: piece names in atlas column order and variants (atlas rows), from the rule file shared with the game. */
export const BOX_WALL_ROLES: readonly string[] = boxWallRules.roles
/** 05's 조각 이음 check (told early at 02–04 as a notice): its marks are the edge lines 04 can put back. */
export const BOX_SEAMS_CHECK = 'boxSeams'
export const BOX_WALL_VARIANTS = boxWallRules.variants.max
/** 손질 guide lines of a box wall on its atlas, each [x1, y1, x2, y2] between cell corners: where the rim ends and the foot begins. */
export interface BoxWallGuides { rim: number[][]; foot: number[][]; pieces?: number[][] }
/** The input slot a box wall takes its material asset through (assetInputs.ts). */
export const BOX_WALL_MATERIAL_SLOT = 'material'

/**
 * W96 문틀 벌 (docs/contracts/w96-box-door.md): door frames for a box wall set, drawn by rule from the set's finished
 * pieces and one door leaf material. Rows of the atlas are the sides, columns the states.
 */
export const DOOR_SIDES = ['up', 'down', 'side', 'side-right'] as const
export type DoorSide = (typeof DOOR_SIDES)[number]
export const DOOR_SIDE_LABELS: Readonly<Record<DoorSide, string>> = { up: '위', down: '아래', side: '왼쪽', 'side-right': '오른쪽' }
export const DOOR_STATES = ['closed', 'open', 'locked'] as const
export type DoorState = (typeof DOOR_STATES)[number]
export const DOOR_STATE_LABELS: Readonly<Record<DoorState, string>> = { closed: '닫힘', open: '열림', locked: '잠김' }
export const DOOR_ROOM_LABEL = '견본 방'
export const LEGACY_DOOR_ROOM_LABEL = '견본 방 · 닫힘과 열림'
/** The input slots of a door set, both on 01: the box wall set and the door leaf material asset. */
export const DOOR_WALL_SLOT = 'wall'
export const DOOR_LEAF_SLOT = 'material'

/**
 * W96 쿼터뷰: the frames of a quarter door set, one row each, a T × 2T cell like a wall piece. Every screen side at the
 * wall's full height, then the sides a room's 「앞벽 낮게」 lowers (screen S and E) at the low height.
 */
export type DoorWallHeight = 'high' | 'low'
export const QUARTER_DOOR_FRAMES: readonly { side: DoorSide; height: DoorWallHeight }[] = [
  ...DOOR_SIDES.map((side) => ({ side, height: 'high' as const })),
  { side: 'down', height: 'low' }, { side: 'side-right', height: 'low' }
]

export interface DoorSettings {
  /** The wall set's view: a top-down set has one row per side, a quarter set `QUARTER_DOOR_FRAMES`. */
  view: 'top-down' | 'quarter'
  /** The wall set's cell. */
  tileSize: number
  /** A 「상자 안」 wall set of this library (input slot `wall`: its confirmed 05 version). */
  wall: string
  /** A confirmed material (input slot `material`), or an empty ID when drawn from leafWords. */
  leaf: string
  leafWords?: string
  /** Closed and open always, then locked when chosen: in `DOOR_STATES` order, the atlas's columns. */
  states: DoorState[]
  /** prop.json `exitSet` of every frame. */
  exitSet: string
}

/** The rows of a door set's atlas: one per side, or one per frame (side and height) of a quarter set. */
export const doorFrames = (door: Pick<DoorSettings, 'view'>): readonly { side: DoorSide; height?: DoorWallHeight }[] =>
  door.view === 'quarter' ? QUARTER_DOOR_FRAMES : DOOR_SIDES.map((side) => ({ side }))

/** One frame's cell: T × T, or T × 2T for a quarter set (the wall piece's). */
export const doorCell = (door: Pick<DoorSettings, 'view' | 'tileSize'>) =>
  ({ width: door.tileSize, height: door.view === 'quarter' ? 2 * door.tileSize : door.tileSize })

export function doorCanvas(door: DoorSettings): { width: number; height: number } {
  const cell = doorCell(door)
  return { width: door.states.length * cell.width, height: doorFrames(door).length * cell.height }
}

export const TOP_WALL_ROLES = topWallRules.pieces.slice(0, topWallRules.required)
const mirroredRoles: Readonly<Record<string, string>> = topWallRules.mirrors
export const TOP_WALL_ORIGINALS = TOP_WALL_ROLES.filter((role) => !mirroredRoles[role])

export function topWallOriginal(role: string): string {
  return mirroredRoles[role] ?? role
}

export function topWallHasFront(role: string): boolean {
  return topWallRules.raised.includes(role)
}

/** Row inside the piece where its opaque art begins. */
export function topWallOpaqueStart(wall: FrontWallSettings, role: string): number {
  return topWallHasFront(role) ? 0 : (wall.frontHeight - 1) * wall.tileSize
}

export const defaultTopWallCapHeight = (tileSize: number): number => Math.floor(tileSize * 3 / 8)

export function topWallFace(wall: FrontWallSettings, role: string, y: number): 0 | 1 | 2 {
  if (y < topWallOpaqueStart(wall, role)) return 0
  const cap = wall.capHeight ?? defaultTopWallCapHeight(wall.tileSize)
  return topWallHasFront(role) && y >= cap ? 2 : 1
}

export function wallPieceHeight(wall: WallSettings): number {
  if (isBoxWall(wall)) return wall.view === 'quarter' ? wall.tileSize * (QUARTER_BOX_WALL.highHeight + 0.5) : wall.tileSize
  return wall.view === 'top-down' ? wall.frontHeight * wall.tileSize : wall.height * wall.tileSize + wall.tileSize / 2
}

export type TileKindSettings =
  | { kind: 'material'; material: MaterialSettings }
  | { kind: 'tileset'; tileset: TilesetSettings }
  | { kind: 'wall'; wall: WallSettings }
  | { kind: 'door'; door: DoorSettings }

export function tileUsesLight(settings: TileKindSettings): boolean {
  if (settings.kind === 'tileset') return tilesetDrawsPack(settings.tileset)
  if (settings.kind === 'wall') return !isBoxWall(settings.wall) || settings.wall.material.source === 'words'
  if (settings.kind === 'door') return !settings.door.leaf
  return false
}

// ── 마무리 값 (문서의 `finish`) ──────────────────────────────

/** A blob in the asset's `blobs/` (core `BlobRef`). */
export interface TileBlobRef {
  hash: string
  ext: 'png'
}

/**
 * The finishing values a stage's version locks with its picture (`PixelDocument.finish`, M6a 1-3절).
 *
 * - `material`: the variants are the document's cuts in order (cut 1 = 변형 1). Nothing else is chosen by hand.
 *   `swatch` says where 05 cut each variant from the 02 swatch (null for variants made from palette swaps or drawn).
 * - `tileset`: which cut holds which tile. `tiles[i]` is the cut of sheet index i (16 or 47 entries); `lower` is the
 *   47-tile plain lower cut (null for 16: the game uses tile 0); `variants` are extra plain-inside cuts per side and
 *   `weights` how often each shows (index 0 = the plain tile). `harmonized`: edge pixels 05's first run evened out.
 * - `wall`: the atlas strips 05 cut from the confirmed picture (one for top-down, two for quarter). The picture itself is
 *   never edited in 05 (wall fixes go back to 04), so the strips always match the cells; null before the first run.
 */
export type TileKindFinish =
  | {
      kind: 'material'
      terrainPack?: NonNullable<TerrainDetailDraft['upper']>
      /**
       * Which game-workbench `material_tile.py` route 05 took (2-1, 2-4절). `swatch`: 2–5 variants cut from the 02
       * swatch; self and mixed seams must both pass, never confirmable with a reason. `drafts`: one variant, or no usable
       * swatch; the other variants start as palette-swap drafts, edges must match, seams alone may be confirmed with a reason.
       */
      route: 'swatch' | 'drafts'
      swatch: { cut: string; x: number; y: number }[] | null
    }
  | {
      kind: 'tileset'
      tiles: string[]
      lower: string | null
      variants: { upper: string[]; lower: string[] }
      weights: { upper: number[]; lower: number[] } | null
      harmonized: { changedPixels: number } | null
      /** Contact pixels were locked in the island before 05 was built. */
      contactsPrepared?: true
      /** M41: only on 06-tile-motion documents (m41-tile-motion.md 1-2). */
      motion?: TileMotion | null
      terrainDetail?: TerrainDetailDraft
    }
  | { kind: 'wall'; pieces: { high: TileBlobRef; low?: TileBlobRef } | null }
  /** W96: 05 makes no picture of its own; the frames are the confirmed atlas as it is. */
  | { kind: 'door' }

// ── 내보내기 묶음 (game-workbench 모양) ─────────────────────

/** Bundle file names. The game already installs these kinds under fixed names, so no renaming is needed. */
export const TILE_KIND_BUNDLE_FILES = {
  material: { tiles: 'tiles.png', json: 'material.json' },
  tileset: { tiles: 'tiles.png', lower: 'lower.png', variants: 'variants.png', detail: 'detail.png', json: 'tileset.json' },
  wall: { high: 'walls.png', low: 'walls-low.png', json: 'wall.json' },
  /** W96: a door set goes out as one prop bundle per frame (docs/contracts/w96-box-door.md), not as a bundle of its own. */
  door: { picture: 'prop.png', json: 'prop.json' }
} as const

/** `asset.json` of a tile-kind bundle: the kind and the production palette. The game writes its own motions. */
export interface TileKindAssetJson {
  version: 1
  kind: TileKind
  palette?: { file: null; colors: string[] }
}

export interface SeamEdgeJson {
  edge: MaterialEdge
  difference: number
  inside: number
  threshold: number
  score: number
  ok: boolean
  severity: 'pass' | 'warning' | 'fail'
  detail?: string
}

/** game-workbench `material.json` (`MaterialOutput`). All fields are aixel's. */
export interface MaterialJson {
  version: 1
  tileSize: number
  repeat: RepeatDirection
  variants: number
  /** One row per variant, one entry per repeated edge (`left right` / `top bottom` / all four). */
  seams: SeamEdgeJson[][]
  /** Variant pairs across each repeated axis, when there are 2–5 variants. */
  mixedSeams?: { axis: 'horizontal' | 'vertical'; from: number; to: number; score: number; severity: 'pass' | 'warning' | 'fail' }[]
}

/** game-workbench `tileset.json` v1 as `tools/make/tileset.py` writes it. All fields are aixel's. */
export interface TilesetJson {
  version: 1
  layout: TilesetLayout
  tileSize: number
  view: TileView
  tileWidth: number
  /** `tileSize` for square views, `tileSize / 2` for quarter. */
  tileHeight: number
  columns: 8
  tiles: { index: number; bitmask: number; atlas: [number, number]; source: [number, number] }[]
  mismatches: { a: number; b: number; direction: 'right' | 'bottom'; pixels: number }[]
  pairs: number
  /** `lower.png` for 47 tiles, null for 16 (tile 0 is the lower ground). `lower.png` is in the bundle either way. */
  lower: 'lower.png' | null
  /** Godot connection names (tilesetRules.json), as tileset.py writes them. */
  godot: Record<string, unknown>
  variants?: { file: 'variants.png'; upper: number; lower: number; weights: { upper: number[]; lower: number[] } }
  terrainDetail?: TerrainDetail
  harmonized?: { changedPixels: number }
  quarterSides?: QuarterSides
}

// ── M41 움직이는 타일 (docs/contracts/m41-tile-motion.md) ─────────────
// Types only: T1 and T2 wire them into the settings, the finish value, the 06 stage and the export.

/** Diagonals are quarter view only (contract 2-2). */
export type TileMotionDirection = 'down' | 'up' | 'left' | 'right' | 'down-right' | 'down-left' | 'up-right' | 'up-left'

/** `finish.motion` of a 06-tile-motion version (contract 1-2). */
export interface TileMotion {
  version: 1
  side: 'upper' | 'lower'
  /** w×w (side, top-down) or S×S with S = w/2 (quarter); alpha 0 or 255. null = no pattern yet. */
  pattern: TileBlobRef | null
  patternFrom: 'material' | 'codex' | 'drawn'
  material: { assetId: string; version: number } | null
  direction: TileMotionDirection
  cuts: 4 | 8 | 16
  /** Whole ms, 20 × cuts to 10000 × cuts. */
  loopMs: number
  /** Mask sheet (contract 3): alpha 255 moves, 0 stays. null = the 06 run makes the first one. */
  mask: TileBlobRef | null
}

export const TILE_MOTION_LIMITS = { cuts: [4, 8, 16], cutMs: { min: 20, max: 10000 }, loopMs: 1600 } as const

export const TILE_MOTION_DIRECTIONS_SQUARE: readonly TileMotionDirection[] = ['down', 'up', 'left', 'right']
export const TILE_MOTION_DIRECTIONS_QUARTER: readonly TileMotionDirection[] = [...TILE_MOTION_DIRECTIONS_SQUARE, 'down-right', 'down-left', 'up-right', 'up-left']
export const TILE_MOTION_DIRECTION_LABELS: Readonly<Record<TileMotionDirection, string>> = {
  down: '↓ 아래로', up: '↑ 위로', left: '← 왼쪽으로', right: '→ 오른쪽으로',
  'down-right': '↘ 오른쪽 아래로', 'down-left': '↙ 왼쪽 아래로', 'up-right': '↗ 오른쪽 위로', 'up-left': '↖ 왼쪽 위로'
}
export const QUARTER_MOTION_WHY = '쿼터뷰는 칸 크기가 4의 배수일 때만 물결을 켤 수 있습니다.'

/** Side of the pattern: w for side and top-down, S = w/2 for quarter (contract 1-2). */
export function tileMotionPatternSize(tileset: Pick<TilesetSettings, 'tileSize' | 'view'>): number {
  return tileset.view === 'quarter' ? tileset.tileSize / 2 : tileset.tileSize
}

/** Why motion cannot be turned on for these settings, or null (contract 1-1). */
export function tileMotionSettingsProblem(tileset: Pick<TilesetSettings, 'tileSize' | 'view'>): string | null {
  return tileset.view === 'quarter' && tileset.tileSize % 4 ? QUARTER_MOTION_WHY : null
}

/** The values a first 06 run starts with; the pattern comes from a material side, else from Codex later. */
export function defaultTileMotion(tileset: Pick<TilesetSettings, 'view'>): TileMotion {
  return {
    version: 1, side: 'lower', pattern: null, patternFrom: 'codex', material: null,
    direction: tileset.view === 'quarter' ? 'down-right' : 'down', cuts: 8, loopMs: TILE_MOTION_LIMITS.loopMs, mask: null
  }
}

/** Why `motion` is out of range for this tileset, or null (contract 1-2). Blobs are the core's to find. */
export function tileMotionProblem(motion: TileMotion, tileset: Pick<TilesetSettings, 'view'>): string | null {
  const blob = (ref: TileBlobRef | null) => ref === null || (typeof ref?.hash === 'string' && /^[a-f0-9]{64}$/.test(ref.hash) && ref.ext === 'png')
  if (motion?.version !== 1) return '움직임 값의 판이 올바르지 않습니다.'
  if (motion.side !== 'upper' && motion.side !== 'lower') return '움직일 쪽을 골라 주세요.'
  const directions = tileset.view === 'quarter' ? TILE_MOTION_DIRECTIONS_QUARTER : TILE_MOTION_DIRECTIONS_SQUARE
  if (!directions.includes(motion.direction)) return tileset.view === 'quarter' ? '흐름 방향을 골라 주세요.' : '대각선 흐름은 쿼터뷰에서만 쓸 수 있습니다.'
  if (!(TILE_MOTION_LIMITS.cuts as readonly number[]).includes(motion.cuts)) return '컷 수는 4, 8, 16 가운데 골라 주세요.'
  const { min, max } = TILE_MOTION_LIMITS.cutMs
  if (!Number.isInteger(motion.loopMs) || motion.loopMs < min * motion.cuts || motion.loopMs > max * motion.cuts) {
    return `한 바퀴 시간은 ${min * motion.cuts}ms부터 ${max * motion.cuts}ms까지입니다(컷마다 ${min}ms 이상).`
  }
  if (!['material', 'codex', 'drawn'].includes(motion.patternFrom)) return '무늬 출처를 확인해 주세요.'
  if ((motion.material !== null) !== (motion.patternFrom === 'material')) return '재질에서 가져온 무늬의 판 기록을 확인해 주세요.'
  if (motion.material && (typeof motion.material.assetId !== 'string' || !Number.isSafeInteger(motion.material.version))) return '재질 판 기록을 확인해 주세요.'
  if (!blob(motion.pattern) || !blob(motion.mask)) return '무늬나 모양 그림의 기록이 올바르지 않습니다.'
  return null
}

/** Bundle files a moving tileset adds; cut k is the k-th band from the top in all three (contract 5-1). */
export const TILE_MOTION_FILES = { tiles: 'motion/tiles.png', lower: 'motion/lower.png', variants: 'motion/variants.png' } as const

/** One edge pair whose two sides differ (contract 4-1, same shape as `tileset.json` `mismatches`; -1 = the lower tile). */
export interface TileMotionMismatch { a: number; b: number; direction: 'right' | 'bottom'; pixels: number }

/** What the 06 stage screen shows (`KindPanelView.tileMotion`). Pictures are data: URLs. */
export interface TileMotionView {
  motion: TileMotion
  view: TileView
  /** Pattern side in px (w, or w/2 for quarter). */
  patternSize: number
  sides: Record<'upper' | 'lower', string>
  /** Each side made from a material asset: its name, the version this tileset pinned and its newest confirmed version. */
  materials: Record<'upper' | 'lower', { assetId: string; name: string; version: number; newest: number } | null>
  pattern: string | null
  /** The mask sheet as the editor paints it (white moves, black stays), or null before the first run. */
  mask: string | null
  /** Cut 0 of the last run (tile sheet with the extra cells), for the mask overlay. */
  sheet: string | null
  /** The last run on this draft, null before it; `fresh` = it ran with these very values (motion key). */
  result: {
    fresh: boolean
    maskPairs: number; maskMismatches: TileMotionMismatch[]
    stillPairs: number; stillMismatches: TileMotionMismatch[]
    dropVariants: { upper: number[]; lower: number[] }
    patternSeams: { vertical: number; horizontal: number }
    clampedAlpha: number
  } | null
  durations: number[]
  /** Review pictures: every cut stacked downwards (cut k = k-th band). */
  island: string | null
  river: string | null
  /** 판 비교: the latest confirmed 06's island cuts, or the 05 island (one band) before any. */
  compare: { label: string; image: string; cuts: number } | null
  /** 「움직임을 처음 확정할 때까지 게임에는 마무리 판 N을 보냅니다」, or null once 06 is confirmed. */
  exportNote: string | null
}

/** `tileset.json` `motion` (contract 5-2). `files.variants` only when `variants` is present. */
export interface TilesetMotionJson {
  version: 1
  side: 'upper' | 'lower'
  cuts: 4 | 8 | 16
  durations: number[]
  files: { tiles: typeof TILE_MOTION_FILES.tiles; lower: typeof TILE_MOTION_FILES.lower; variants?: typeof TILE_MOTION_FILES.variants }
}

/** game-workbench `wall.json` v1 (`wallOutputSizes` reads it). All fields are aixel's. */
export interface QuarterWallJson {
  version: 1
  view: 'quarter'
  tileSize: number
  tileWidth: number
  tileHeight: number
  columns: WallLayout
  high: { file: 'walls.png'; height: number }
  low: { file: 'walls-low.png'; height: number }
  /** In wallRules.json order: role and neighbour mask per piece, `atlas: [index, 0]`. */
  pieces: { index: number; role: string; mask: number; atlas: [number, 0] }[]
  /** wallRules.json `fallback`. */
  fallback: number
}

export interface TopWallJson {
  version: 2
  view: 'top-down'
  tileSize: number
  frontHeight: 1 | 2
  file: 'walls.png'
  columns: number
  pieces: { index: number; role: string; atlas: [number, 0]; flipX: boolean }[]
  fallback: number
}

/** W95 game-workbench `wall.json` v3 (`readBoxWallOutput` reads it): no `flipX`, `frontHeight` or `fallback`. */
export interface BoxWallJson {
  version: 3
  view: 'top-down'
  shape: 'box'
  tileSize: number
  file: 'walls.png'
  /** One column per piece; one row per variant. */
  columns: number
  variants: { count: number; pick: string }
  /** In boxWallRules.json `roles` order, `atlas: [index, 0]`. */
  pieces: { index: number; role: string; atlas: [number, 0] }[]
}

/** W96. Both banks share the same anchor, including the short front pieces. */
export interface QuarterBoxWallJson extends Omit<BoxWallJson, 'view'> {
  view: 'quarter'
  tileWidth: number
  tileHeight: number
  highHeight: number
  lowHeight: number
  anchor: [number, number]
}

export const QUARTER_BOX_WALL = boxWallRules.quarter
export type WallJson = QuarterWallJson | TopWallJson | BoxWallJson | QuarterBoxWallJson

/**
 * Fields `export.json` gains for a tileset (bundle version stays 2). The game installs materials under its own folder
 * names, so a side made from a material names it by aixel ids; the game turns it into its map terrain identity.
 */
export interface TilesetExportFields {
  materials: {
    upper: { source: 'words'; description: string } | { source: 'asset'; assetId: string; name: string }
    lower: TilesetExportFields['materials']['upper'] | { source: 'empty' }
  }
}

// ── 새 에셋 만들기 ────────────────────────────────────────

/** `createAsset` (stageSetup.ts) for the tile kinds. Same fields as M6a's `KindAssetRequest`, with tile settings. */
export interface TileKindAssetRequest {
  root: string
  name: string
  request: string
  gameId: string | null
  profileVersion?: number
  /** M26: as `CharacterRequest.palette` (character.ts). */
  palette?: PaletteRef | null
  settings: TileKindSettings
  /** Other assets this one starts from (a tileset's materials, a design source); validated by the main process. */
  assetInputs: AssetInputChoice[]
}

// ── 값 범위 ────────────────────────────────────────────────

const whole = (n: number, min: number, max: number): boolean => Number.isInteger(n) && n >= min && n <= max
const TILE_SIZE_TEXT = '한 칸 크기는 8부터 64px까지로 적어 주세요.'
const EVEN_TEXT = '쿼터뷰는 반 칸씩 맞물려 한 칸 크기가 짝수여야 합니다.'
export const TILESET_WORDS_LIMIT = 200

export function materialSettingsProblem(material: MaterialSettings): string | null {
  if (!whole(material.tileSize, 8, 64)) return TILE_SIZE_TEXT
  if (!whole(material.variants, 1, MATERIAL_VARIANT_LIMIT)) return `변형은 1부터 ${MATERIAL_VARIANT_LIMIT}종까지로 골라 주세요.`
  return null
}

function wordsProblem(choice: TilesetSettings['lower']): string | null {
  if (choice.source !== 'words') return null
  const length = [...choice.description.trim()].length
  if (length === 0) return '재질을 고르거나 말로 설명해 주세요.'
  if (length > TILESET_WORDS_LIMIT) return `재질 설명은 ${TILESET_WORDS_LIMIT}자까지 적을 수 있습니다.`
  return null
}

function sameMaterial(a: TilesetMaterialChoice, b: TilesetSettings['lower']): boolean {
  if (a.source === 'words' && b.source === 'words') return a.description.trim() === b.description.trim()
  return a.source === 'asset' && b.source === 'asset' && a.assetId === b.assetId
}

/** M54: both sides are confirmed material assets, so the app joins them into the first 시안 instead of an AI drawing. */
export function tilesetJoinsMaterials(tileset: Pick<TilesetSettings, 'upper' | 'lower'>): boolean {
  return tileset.upper.source === 'asset' && tileset.lower.source === 'asset'
}

export function tilesetDrawsPack(tileset: Pick<TilesetSettings, 'view' | 'lower'>): boolean {
  return tileset.lower.source === 'empty' || tileset.view === 'quarter'
}

/**
 * W83 E2: the app can paint the island by a 경계 모양: the upper side a confirmed material and the lower one too, or
 * 「빈 곳」 (clear, with the side view's 위·아래·옆 장식).
 */
export function tilesetJoinsShape(tileset: Pick<TilesetSettings, 'upper' | 'lower'>): boolean {
  return tileset.upper.source === 'asset' && (tileset.lower.source === 'asset' || tileset.lower.source === 'empty')
}

/**
 * M54: the words a joined tileset starts with when the request is left empty. The name carries the tile count, so
 * the 16- and 47-tile tilesets of the same two materials are told apart in the library.
 */
export function joinedTilesetWords(upper: string, lower: string, layout: number): { request: string; name: string } {
  const pair = `${upper}${wordJosa(upper, '과', '와')} ${lower}`
  return { request: `${pair} 경계`, name: `${pair} ${layout}장` }
}

/** W95: the request and name of a box wall made without typing them: its material's words or its material asset's name. */
export function boxWallWords(material: string): { request: string; name: string } | null {
  return material ? { request: `${material} 벽`, name: `${material} 벽` } : null
}

export function tilesetQuarterSides(tileset: TilesetSettings): QuarterSides | undefined {
  if (tileset.view === 'quarter') return parseQuarterSides(tileset.quarterSides)
}

/**
 * Settings only; whether a chosen material is usable (same tile size, confirmed 05, colour limit) is checked by core.
 * `kept`: the settings saved before a change that keeps both sides (움직임 끄고 켜기). An older tileset with the same
 * material on both sides then stays usable; the two sides must differ only when a tileset is made or a side changes.
 */
export function tilesetSettingsProblem(tileset: TilesetSettings, kept?: Pick<TilesetSettings, 'upper' | 'lower'>): string | null {
  if (!whole(tileset.tileSize, 8, 64)) return TILE_SIZE_TEXT
  if (tileset.view === 'quarter' && tileset.tileSize % 2) return EVEN_TEXT
  if (tileset.quarterSides !== undefined && !tilesetQuarterSides(tileset)) return '쿼터뷰 타일셋의 옆면 설정을 확인해 주세요.'
  if (tileset.motion !== undefined && tileset.motion !== 'scroll') return '움직임은 없음이나 흐르는 물로 골라 주세요.'
  if (tileset.motion) {
    const motion = tileMotionSettingsProblem(tileset)
    if (motion) return motion
  }
  if (tileset.upper.source !== 'asset' && tileset.upper.source !== 'words') return '위 재질을 골라 주세요.'
  if (tileset.upper.source === 'words' && !tileset.upper.description.trim()) return '위 재질을 고르거나 설명해 주세요.'
  if (tileset.lower.source === 'words' && !tileset.lower.description.trim()) return '아래 재질을 고르거나 설명해 주세요. 바탕이 필요 없으면 빈 곳을 고르세요.'
  const words = wordsProblem(tileset.upper) ?? wordsProblem(tileset.lower)
  if (words) return words
  const sidesKept = kept !== undefined && JSON.stringify([kept.upper, kept.lower]) === JSON.stringify([tileset.upper, tileset.lower])
  if (!sidesKept && sameMaterial(tileset.upper, tileset.lower)) return '위와 아래에 서로 다른 재질을 고르거나 설명해 주세요.'
  return null
}

export function wallSettingsProblem(wall: WallSettings): string | null {
  if (!whole(wall.tileSize, 8, 64)) return TILE_SIZE_TEXT
  if (isBoxWall(wall)) {
    if (wall.view === 'quarter' && wall.tileSize % 2) return EVEN_TEXT
    if (wall.view === 'quarter' && wall.variants !== undefined && !whole(wall.variants, 1, BOX_WALL_VARIANTS)) return `변형 수는 1부터 ${BOX_WALL_VARIANTS}장까지로 골라 주세요.`
    if (wall.material?.source !== 'asset' && wall.material?.source !== 'words') return '재질을 고르거나 말로 설명해 주세요.'
    if (wall.material.source === 'asset' && !wall.material.assetId) return '재질을 고르거나 말로 설명해 주세요.'
    if (wall.floor !== null && typeof wall.floor !== 'string') return '바닥을 다시 골라 주세요.'
    return wordsProblem(wall.material)
  }
  if (wall.view === 'top-down') {
    if (wall.shape !== undefined && wall.shape !== 'front') return '벽 모양은 상자 안이나 앞면만으로 골라 주세요.'
    if (wall.frontHeight !== 1 && wall.frontHeight !== 2) return '앞면 높이는 1칸 또는 2칸으로 골라 주세요.'
    if (wall.capHeight != null && !whole(wall.capHeight, 1, wall.tileSize - 1)) return `윗면 높이는 1부터 ${wall.tileSize - 1}px까지로 골라 주세요.`
    return null
  }
  if (wall.view !== 'quarter') return '벽 세트의 시점은 위에서 봄이나 쿼터뷰로 골라 주세요.'
  if (wall.tileSize % 2) return EVEN_TEXT
  if (!whole(wall.height, 1, 4)) return '벽 높이는 1부터 4칸까지로 골라 주세요.'
  return null
}

export function doorSettingsProblem(door: DoorSettings): string | null {
  if (door.view !== 'top-down' && door.view !== 'quarter') return '문틀 벌의 시점은 위에서 봄이나 쿼터뷰로 골라 주세요.'
  if (!whole(door.tileSize, 8, 64)) return TILE_SIZE_TEXT
  if (door.view === 'quarter' && door.tileSize % 2) return '쿼터뷰 문틀 벌의 한 칸은 짝수여야 합니다.'
  if (typeof door.wall !== 'string' || !door.wall) return '상자 안 벽 세트를 골라 주세요.'
  if (door.leafWords !== undefined && typeof door.leafWords !== 'string') return '문짝 재질 설명을 다시 적어 주세요.'
  if (typeof door.leaf !== 'string' || (!door.leaf && !door.leafWords?.trim())) return '문짝 재질을 고르거나 설명을 적어 주세요.'
  if (door.leaf && door.leafWords?.trim()) return '문짝 재질과 설명 중 하나를 골라 주세요.'
  if (door.leafWords && door.leafWords.length > 200) return '문짝 재질 설명은 200자까지 적을 수 있습니다.'
  const states = DOOR_STATES.filter((state) => door.states.includes(state))
  if (states.length !== door.states.length || !door.states.every((state, i) => state === states[i]) ||
      states[0] !== 'closed' || states[1] !== 'open') return '닫힘과 열림은 꼭 만들고, 잠김은 고를 수 있습니다.'
  if (!/^[a-z][a-z0-9_]{1,31}$/.test(door.exitSet)) return '벌 이름은 영문 소문자로 시작하고 소문자, 숫자, _를 써서 2–32자로 적어 주세요.'
  return null
}

export function tileKindSettingsProblem(settings: TileKindSettings): string | null {
  if (settings.kind === 'material') return materialSettingsProblem(settings.material)
  if (settings.kind === 'tileset') return tilesetSettingsProblem(settings.tileset)
  if (settings.kind === 'door') return doorSettingsProblem(settings.door)
  return wallSettingsProblem(settings.wall)
}

// ── 02 캔버스 ──────────────────────────────────────────────

/** 02–04 of a material work on one tile. 05 adds the other variants as cuts of the same size. */
export function materialCanvas(material: MaterialSettings): { width: number; height: number } {
  return { width: material.tileSize, height: material.tileSize }
}

/**
 * Side of the reference island in tiles (game-workbench `tilesetRules.json` `island`: 14 rows of 14). 16 tiles use the
 * corner grid, a tile smaller each way.
 */
export const TILESET_ISLAND_SIDE = 14

/** game-workbench `tileDimensions`: one tile's picture size. */
export function tilesetTileSize(tileset: TilesetSettings): { width: number; height: number } {
  return { width: tileset.tileSize, height: tileset.view === 'quarter' ? Math.ceil(tileset.tileSize / 2) : tileset.tileSize }
}

/** game-workbench `tilesetCanvas`: the island alone. */
export function tilesetIslandCanvas(tileset: TilesetSettings): { width: number; height: number } {
  const side = TILESET_ISLAND_SIDE - (tileset.layout === 16 ? 1 : 0)
  const { width: w, height: h } = tilesetTileSize(tileset)
  if (tileset.view === 'quarter') return { width: Math.ceil(side * w), height: Math.ceil(side * h) }
  return { width: side * w, height: side * h }
}

/**
 * Side of the upper-material patch beside a 47-tile island, in tiles (game-workbench `tilesetRules.json`
 * `variants.patchSize`, `variantPatch`). game-workbench turns it on for every new 47-tile tileset; 05 finds the upper
 * variants in it. 16 tiles have no patch (their variants come from the island's plain tiles).
 */
export const TILESET_PATCH_SIDE = 4

/** game-workbench `tilesetSampleCanvas`: 02–04 of a tileset work on the island, plus the patch for 47 tiles. */
export function tilesetCanvas(tileset: TilesetSettings): { width: number; height: number } {
  const island = tilesetIslandCanvas(tileset)
  if (tileset.layout === 16) return island
  const { width: w, height: h } = tilesetTileSize(tileset)
  return { width: island.width + (TILESET_PATCH_SIDE + 1) * w, height: Math.max(island.height, TILESET_PATCH_SIDE * h) }
}

/**
 * game-workbench `TileTransform`: one tile turned or mirrored in 05 to fix a wrong mask (타일 보기 > 시계 방향 90°,
 * 좌우 뒤집기, 위아래 뒤집기). Exact pixel moves, no resampling. Quarter view: no turning (diamonds), mirroring only.
 * Applied by the core as one cell edit on that tile's cut (`AixelStagesApi.transformTile`).
 */
export interface TileTransform {
  /** The cut of the tile (`finish.tiles[i]` or `finish.lower`). */
  cut: string
  rotate: 0 | 90 | 180 | 270
  flipX: boolean
  flipY: boolean
}

/** game-workbench `wallSlots`: 02–04 of a wall set work on the reference frame with one slot per piece. */
export function wallSlots(wall: WallSettings): { width: number; height: number; boxes: [number, number][] } {
  const size = wall.tileSize
  const pieceHeight = wallPieceHeight(wall)
  // W95: a box wall is the atlas itself, a column per piece and a row per variant, with no gaps.
  if (isBoxWall(wall)) {
    const rows = wall.view === 'quarter' ? (wall.variants ?? BOX_WALL_VARIANTS) * QUARTER_BOX_WALL.banks.length : BOX_WALL_VARIANTS
    return {
      width: BOX_WALL_ROLES.length * size,
      height: rows * pieceHeight,
      boxes: Array.from({ length: BOX_WALL_ROLES.length * rows }, (_, i): [number, number] =>
        [i % BOX_WALL_ROLES.length * size, Math.floor(i / BOX_WALL_ROLES.length) * pieceHeight])
    }
  }
  if (wall.view === 'top-down') {
    const cols = Math.ceil(TOP_WALL_ORIGINALS.length / 2)
    return {
      width: (2 * cols + 1) * size,
      height: 2 * pieceHeight + 3 * size,
      boxes: TOP_WALL_ORIGINALS.map((_, i) => [size + i % cols * 2 * size, size + Math.floor(i / cols) * (pieceHeight + size)])
    }
  }
  const cols = wall.layout / 2
  const top = Math.floor(size * 7 / 8)
  const stride = pieceHeight + 3 * size - 2 * top
  return {
    width: (cols * 5 + 1) * size / 2,
    height: 2 * pieceHeight + 3 * size,
    boxes: Array.from({ length: wall.layout }, (_, i): [number, number] => [size + i % cols * (5 * size / 2), top + Math.floor(i / cols) * stride])
  }
}

// ── 확정의 까닭 (이음새와 이웃만 실패할 때) ─────────────────

/**
 * Checks a person may confirm past with a written reason (game-workbench: material seams, tileset neighbours). Any
 * other failing block check still refuses confirming. Reason: 1–200 characters after trimming.
 *
 * Material `seams` exists only on the `drafts` route; the `swatch` route checks `selfSeams` and `mixedSeams`, which are
 * not listed, so a swatch material cannot be confirmed past them.
 */
export const REASON_CONFIRMABLE_CHECKS: Readonly<Record<TileKindStageId, readonly string[]>> = {
  [MATERIAL_FINISH_STAGE]: ['seams'],
  [TILESET_FINISH_STAGE]: ['neighbours'],
  // W95 box wall: the floor differs by room, so its two checks may be confirmed past with a reason.
  [WALL_FINISH_STAGE]: ['boxFloor', 'boxFoot'],
  [DOOR_FINISH_STAGE]: [],
  [TILESET_MOTION_STAGE]: ['maskNeighbours', 'stillNeighbours']
}
export const CONFIRM_REASON_LIMIT = 200
/**
 * W95: a box wall's floor checks do not stop its 마무리 result from being taken. The floor differs by room, and the
 * reason they are confirmed past is asked once the result is the 작업본.
 */
export const takenPastCheck = (stageId: string, id: string): boolean =>
  stageId === WALL_FINISH_STAGE && REASON_CONFIRMABLE_CHECKS[WALL_FINISH_STAGE].includes(id)

// ── 타일셋 변형 더하기 (2-1절) ─────────────────────────────

/** Extra plain-inside variants per side (game-workbench `tilesetRules.json` `variants.limit`). */
export const TILESET_VARIANT_LIMIT = 5
export type TileVariantSide = 'upper' | 'lower'

export const LEGACY_TILESET_REMAKE = '옛 타일셋의 큰 시안은 줄여서 다시 만들 수 없습니다. 같은 재질과 설정으로 새 타일셋을 만들어 주세요.'
