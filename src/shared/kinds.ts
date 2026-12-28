import type { AssetViewpoint } from './mannequin'
import type { StartShape } from './effects/params'
/**
 * M6a 약속: 캐릭터 말고 종류(아이템, 소품, 이펙트). M6b(재질, 타일셋, 벽 세트)도 같은 표로 들어옵니다.
 * Plain data only: the window, the main process, the CLI and the Python run folder use these shapes.
 * Explained in docs/contracts/m6a-kinds.md.
 */

import type { AssetInputChoice } from './assetInputs'
import type { PaletteRef } from './palettes'
import type { StyleRef } from './styles'
import type { PlannedAs } from './openRequest'
import type { LibraryDesignPick } from './stageSetup'
import { DOOR_FINISH_STAGE, MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, TILESET_MOTION_STAGE, WALL_FINISH_STAGE, tileKindSettingsProblem, type CoverPlan, type TileKindFinish, type TileKindPanel, type TileKindSettings, type TileMotionView } from './tileKinds'
import type { CellPoint, InputVersionRef } from './stages'
import type { EffectFramesView } from './effectStage'
import { finishOn, type FinishSettings } from './finish'
import { UI_PARTS, type UiPart } from './ui'
import type { EffectLayeredRequest, LayeredRequest, LayeredStageView } from './layered/types'

// ── 종류 ───────────────────────────────────────────────────

/** Same ids as core `ASSET_KINDS` (src/core/asset.ts). `src/core/kinds/registry.ts` checks that the two lists match. */
export type KindId = 'character' | 'item' | 'prop' | 'material' | 'tileset' | 'wall' | 'door' | 'effect' | 'background' | 'ui'

// A character has its own rules. A wall can also follow an unprofiled door to its receiving game.
const WITHOUT_PROFILE: readonly string[] = ['item', 'door', 'effect', 'wall']
const COPY_PER_GAME: readonly string[] = [...WITHOUT_PROFILE, 'prop', 'material', 'tileset', 'background', 'ui']
export const copiedPerGame = (kind: string): boolean => COPY_PER_GAME.includes(kind)
export const canTargetWithoutProfile = (kind: string): boolean => WITHOUT_PROFILE.includes(kind)

/** The kinds M6a makes besides characters. */
export type M6aKind = 'item' | 'prop' | 'effect'

/** One button of 새 에셋 > 종류. Shown in this order; a closed one stays in place, off, with its reason beside it. */
export interface KindCard {
  id: KindId
  label: string
  /** One line of examples under the button. */
  examples: string
  /** Why the button is off, or null when the kind can be made. */
  closedWhy: string | null
}

/**
 * The state at the end of M6a. M6a-core shows it once the kind's stages and export work end to end; until then the
 * screen keeps its own list. M6b opens the last three the same way.
 */
export const KIND_CARDS: readonly KindCard[] = [
  { id: 'character', label: '캐릭터', examples: '고블린, 기사, 동물', closedWhy: null },
  { id: 'item', label: '아이템', examples: '칼, 물약, 열쇠', closedWhy: null },
  { id: 'prop', label: '소품', examples: '나무, 돌, 상자, 횃불', closedWhy: null },
  { id: 'background', label: '배경', examples: '하늘, 먼 산, 실내 배경', closedWhy: null },
  { id: 'effect', label: '이펙트', examples: '불꽃, 먼지, 베기 자국', closedWhy: null },
  { id: 'ui', label: '게임 UI', examples: '창, 대화 상자, 체력 막대, 단추', closedWhy: null },
  { id: 'material', label: '재질', examples: '돌바닥, 풀, 천', closedWhy: null },
  { id: 'tileset', label: '타일셋', examples: '풀과 흙 경계, 벽', closedWhy: null },
  { id: 'wall', label: '벽 세트', examples: '석벽, 목재 벽', closedWhy: null },
  { id: 'door', label: '문틀 벌', examples: '상자 벽의 네 방향 문', closedWhy: null }
]

// ── 단계 이름 ──────────────────────────────────────────────

/**
 * Stage ids the M6a kinds add. Items and props use the character base line (01–04) first; effects use 01, 02 and
 * their own 04. The graph per kind is in docs/contracts/m6a-kinds.md 2절 and is built by `src/core/stages/kinds.ts`.
 */
export const ITEM_FINISH_STAGE = '05-item'
export const ITEM_POSES_STAGE = '06-poses'
export function itemAnimationStage(version: number, finish?: FinishSettings | null): string {
  const stage = `item-animation-${version}`
  if (!finishOn(finish)) return stage
  const { outline, shade, antialias } = finish
  const edge = outline ? `${outline.neighbors}${outline.color.replace('#', '')}` : '0'
  return `${stage}-${edge}-${shade ? shade.light : 'off'}-${antialias ? antialias.minRun : 0}`
}
export const isItemAnimationStage = (stage: string): boolean => /^item-animation-[1-9]\d*(?:-[a-z0-9]+)*$/.test(stage)
export const PROP_FINISH_STAGE = '05-prop'
/** W160: 상태 그림 of a one-picture prop, after 05 마무리; only while the request names states (`KindRequestFile.states`). */
export const PROP_STATES_STAGE = '06-states'
/** W214: 「성공 연출」 of a one-picture prop: cuts played once when a room's goal is met (src/core/kinds/propAnimation.ts). */
export const PROP_ANIMATION_STAGE = 'prop-animation'
/** The widest sheet the game takes. */
export const PROP_ANIMATION_MAX_SHEET = 16384
export const PROP_STATES = ['open', 'broken', 'flipped'] as const
export type PropState = (typeof PROP_STATES)[number]
export const PROP_STATE_LABELS: Readonly<Record<PropState, string>> = { open: '열림', broken: '부서짐', flipped: '뒤집힘' }
export const PROP_LIGHT_COLORS = { warm: '#ffc773', white: '#ffffff' } as const
export const PROP_LIGHT_NAMES: Record<string, string> = { [PROP_LIGHT_COLORS.warm]: '따뜻한 색', [PROP_LIGHT_COLORS.white]: '흰색' }
export const EFFECT_FRAMES_STAGE = '04-frames'
export const EFFECT_FINISH_STAGE = '05-effect'
/** M37: 레이어 편집 of a layered prop, between 04 손질 (the base) and 05 마무리 (m37-layers.md 3-2). */
export const PROP_LAYERS_STAGE = '04-layers'

export const KIND_STAGE_LABELS: Readonly<Record<string, string>> = {
  [ITEM_FINISH_STAGE]: '마무리',
  [ITEM_POSES_STAGE]: '자세',
  [PROP_FINISH_STAGE]: '마무리',
  [EFFECT_FRAMES_STAGE]: '프레임',
  [EFFECT_FINISH_STAGE]: '마무리',
  [PROP_LAYERS_STAGE]: '레이어 편집',
  [PROP_STATES_STAGE]: '상태'
}

/**
 * Which kind panel a stage shows beside the picture (`StageDef.kindPanel`).
 * - `item`: the grip point (손에 드는 물건만), size, light and dark backdrops at 1, 2 and 4 times.
 * - `poses`: the four poses side by side with grip and tip points.
 * - `prop`: anchor, collision box and light point on the tile grid.
 * - `effect-frames`: the M4 timeline (frames, durations, onion skin) for an effect's frames.
 * - `effect`: the sheet played at its durations, the anchor and 반복.
 * - `layers`: M37 the layer editor of a layered prop (`KindPanelView.layered`).
 * - `states`: W160 the prop's state pictures beside its present look (`KindPanelView.propStates`).
 */
export type KindPanel = 'item' | 'poses' | 'prop' | 'effect-frames' | 'effect' | 'layers' | 'states' | TileKindPanel

// ── 새 에셋 요청의 종류별 설정 ─────────────────────────────

export const ITEM_SIZES = [8, 16, 24, 32, 48, 64] as const
export type ItemSize = (typeof ITEM_SIZES)[number]

/**
 * W174: the empty cells around an item's picture. 06 자세 turns a held item on the icon's own canvas without shrinking it,
 * so one painted corner to corner leaves an eighth free on every side, and one more cell for the empty border of the turned picture.
 */
export const itemMargin = (size: number, turned: boolean): number => turned ? size / 8 + 1 : 1

/** Why the 네 자세 of an item `span` cells long do not fit its canvas. */
export function posesTooBig(size: number, span: number): string {
  const larger = ITEM_SIZES.find((n) => n >= span)
  const what = `무기를 돌리면 ${span}칸이라 ${size}×${size}px 그림판에 들어가지 않습니다.`
  return larger ? `${what} 픽셀화에서 그림판을 ${larger}×${larger}px로 넓혀 주세요.` : `${what} 가장 큰 그림판도 넘으니 더 짧게 다시 그려 주세요.`
}

export interface ItemSettings {
  /** The square canvas in cells. */
  size: ItemSize
  /** Held in a hand: 05 picks a grip point; otherwise the grip is null and 05 has no grip handle. */
  held: boolean
  /**
   * A character asset of this library (its assetId) that holds the item. Only with `held`. When set, the graph has
   * 06 자세 and the bundle carries the four weapon poses.
   */
  madeFor: string | null
}

/** Same three views as the game's prop settings. A profile's `side` is `side`, `top` is `top-down`; `quarter` is picked by hand. */
export type PropView = 'side' | 'top-down' | 'quarter'
export type PropLightColor = 'warm' | 'white'
export type PropLightRange = 'small' | 'medium' | 'large'

/** W95: `side-right` is the frame of a top-down room's right wall, drawn as it is (the game mirrors `side` without one). */
export const EXIT_SIDES = { up: '위', down: '아래', side: '옆', 'side-right': '오른쪽' } as const
export const EXIT_STATES = { closed: '닫힘', open: '열림', locked: '잠김' } as const

/** The sides a view's door frame can face and their names: top-down has a left (`side`) and a right frame. */
export function exitSidesOf(view: PropView): [keyof typeof EXIT_SIDES, string][] {
  const sides = Object.entries(EXIT_SIDES) as [keyof typeof EXIT_SIDES, string][]
  return view === 'top-down' ? sides.map(([side, label]) => [side, side === 'side' ? '왼쪽' : label]) : sides.filter(([side]) => side !== 'side-right')
}

export interface ExitFrameFields {
  exitSide?: keyof typeof EXIT_SIDES
  exitState?: keyof typeof EXIT_STATES
  exitSet?: string
  /** W95 「바닥에 눕힘」: a top-down door frame drawn flat with the box walls, under every actor. Left out otherwise. */
  exitLayer?: 'floor'
  /** W96 쿼터뷰 문틀 벌: the frame of a quarter box wall at its full height or with the room's front walls low. */
  exitWallHeight?: 'high' | 'low'
}

export interface PropSettings extends ExitFrameFields {
  /** Tiles the prop stands on, 1–8 each. */
  footprint: { cols: number; rows: number }
  /** One tile in pixels, 8–64 (even for `quarter`). From the profile's tile size, or 16. */
  tileSize: number
  /** Extra rows above the footprint the picture may use, 0–8. */
  heightAllowance: number
  view: PropView
  /** A prop that gives off light (candle, torch), or null. 05 picks where it shines from. */
  light: { color: PropLightColor; range: PropLightRange } | null
  /** A 1×1 prop used as a room exit frame. */
  exitFrame: boolean
}

/** Old prop requests and saved checks may contain this retired setting. */
export function withoutPropShadow({ shadow: _shadow, ...settings }: PropSettings & { shadow?: unknown }): PropSettings {
  return settings
}

export type EffectPlacement = 'ground' | 'rise' | 'hit'

export function effectAnchor(width: number, height: number, placement?: EffectPlacement, view?: AssetViewpoint) {
  const bottom = placement === 'rise' || (placement === 'ground' && view === 'side')
  return { x: Math.floor(width / 2), y: bottom ? height : Math.floor(height / 2) }
}

export interface EffectSettings {
  placement?: EffectPlacement
  /** One frame in cells, 8–256 each (up to 512 for a 2D drawing, see `paintSettingsProblem`). */
  frameWidth: number
  frameHeight: number
  /** Frames the 04 run draws, 1–64. People may add or remove frames in the editor afterwards. */
  frameCount: number
  /** Starting duration of every frame, 20–60000 ms (the game refuses shorter or longer ones). */
  durationMs: number
  suggestTiming?: boolean
  /** Plays over and over (true) or once, stopping on the last frame (false). */
  loop: boolean
}

export type KindSettings =
  | TileKindSettings
  /** `pixel`: drawn in pixels on the game's own screen size (W175); absent for a 2D painting. */
  | { kind: 'background'; background: { size: { width: number; height: number }; pixel?: true } }
  /** W209: the parts it starts with; the document says which it has later. */
  | { kind: 'ui'; ui: { parts: UiPart[] } }
  | { kind: 'item'; item: ItemSettings }
  | { kind: 'prop'; prop: PropSettings }
  | { kind: 'effect'; effect: EffectSettings }

// ── 마무리 값 (문서의 `finish`) ──────────────────────────────

export const WEAPON_POSES = ['held', 'raised', 'swing_a', 'swing_b'] as const
export type WeaponPose = (typeof WEAPON_POSES)[number]
/** Degrees counterclockwise from screen right, as the game checks them. */
/** How far a pose's points may be off, as the pose check judges them (python/kinds_poses.py). */
export const POSE_ANGLE_OFF = 10
export const POSE_LENGTH_OFF = 2
export const WEAPON_POSE_ANGLES: Readonly<Record<WeaponPose, number>> = { held: -30, raised: 110, swing_a: 20, swing_b: -70 }
export const WEAPON_POSE_LABELS: Readonly<Record<WeaponPose, string>> = {
  held: '앞으로 내린 채 듦', raised: '머리 위로 치켜듦', swing_a: '내리치는 중간', swing_b: '내리친 끝'
}

/** A box in pixel edges: x and y from the top-left, width and height at least 1. */
export interface EdgeBox {
  x: number
  y: number
  width: number
  height: number
}

export interface PoseCell {
  /** The cut (frame id) of the 06 document that shows this pose. Made by the core when the drawn poses are taken in. */
  frameId: string
  /**
   * Pixel cells (0 to size − 1), both on opaque cells. null between taking in the drawn poses and marking the points
   * (2-1절); 06 is confirmed only with all eight points set and four different cuts.
   */
  grip: CellPoint | null
  tip: CellPoint | null
}

export type HoldSide = 'left' | 'right'

export interface ItemHold {
  hand?: HoldSide
  layer?: 'front' | 'back'
}

export function isItemHold(value: unknown): value is ItemHold {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { hand, layer } = value as Partial<ItemHold>
  return (hand !== undefined || layer !== undefined) &&
    Object.keys(value).every(key => key === 'hand' || key === 'layer') &&
    (hand === undefined || hand === 'left' || hand === 'right') &&
    (layer === undefined || layer === 'front' || layer === 'back')
}

export type HolderFacing = 'front' | 'back'

export interface HolderPicture {
  preview: string
  foot: number
  width: number
  height: number
  head?: number[]
  motion?: string
  cut?: number
  hand?: { at: CellPoint; pose?: WeaponPose; layer: NonNullable<ItemHold['layer']> }
  hands?: Partial<Record<HoldSide, NonNullable<HolderPicture['hand']>>>
  sideUnknown?: boolean
}

/**
 * The finishing values a stage's version locks with its picture. Lives in the pixel document as the optional field
 * `finish` (proposal: docs/contracts/m6a-kinds.md 1절), so confirm, the document hash and undo (value edits on
 * `['finish', …]`) work as they do for cells.
 *
 * Coordinates:
 * - `item.grip`, `poses.*.grip`, `poses.*.tip`: pixel cells, 0 to size − 1 (the game's `item.json`).
 * - `item.anchor`: pixel edges. Omitted in older drafts, `null` after explicitly clearing it.
 * - `prop.anchor`, `prop.collision`, `prop.light.at`: pixel edges, 0 to width or height inclusive (the bottom edge is
 *   y = height), as the game's `prop.json`.
 * - `effect.anchor`: pixel edges inside one frame, 0 to frameWidth or frameHeight inclusive (the game's `sheet.anchor`).
 */
export type KindFinish =
  | TileKindFinish
  | { kind: 'item'; grip: CellPoint | null; anchor?: CellPoint | null; hold?: ItemHold }
  | { kind: 'poses'; poses: Record<WeaponPose, PoseCell> }
  | {
      kind: 'prop'
      anchor: CellPoint
      collision: EdgeBox
      /** Color `#rrggbb` and radius in pixels from the request's light setting; `at` is picked in 05. */
      light: { color: string; radius: number; at: CellPoint } | null
    }
  | { kind: 'effect'; anchor: CellPoint; loop: boolean }
  /** The cut of each state picture the prop has. */
  | { kind: 'states'; states: Partial<Record<PropState, string>> }

export interface PropColorChoice {
  png: string
  choice?: 'original' | 'expanded'
  stamp?: string
}

export interface PropColorPreview {
  stamp: string
  width: number
  height: number
  sourceCount: number
  paletteCount: number
  gameCount: number
  full: boolean
  added: string[]
  original: { png: string; colors: string[] }
  expanded: { png: string; colors: string[] } | null
}

/** W160: the prop's present look and its state pictures, on 05 마무리 and 06 상태. */
export interface PropStatesView {
  undoPng?: PropState
  gameColors?: number
  /** The confirmed 05 picture the states are drawn from; null before 05 is confirmed. */
  present: string | null
  cells: { state: PropState; frameId: string | null; preview: string | null }[]
  /** Why no state can be added now, or null. */
  why: string | null
}

/** What a finishing stage shows beside the picture (`StageView.kindPanel`). */
export interface KindPanelView {
  tileCuts?: { id: string; preview: string }[]
  tileSettings?: TileKindSettings
  found?: number
  panel: KindPanel
  /**
   * The stage still needs its first run: a finishing stage its script never judged, or 04 프레임 still holding only the
   * copied 02 picture of a several-frame request. The stage screen shows the 「… 실행」 card instead of 다시 요청.
   */
  firstRun: boolean
  /** The draft's values, or the latest version's when there is no draft; null before the first run. */
  finish: KindFinish | null
  /** 05 소품: the box the finishing script suggests from the lowest three opaque rows. Shown, never applied by itself. */
  suggestedCollision: EdgeBox | null
  /** W65 05 소품: the box a new prop starts with (everything below the 위쪽 여유), for 「기본 영역으로」. */
  defaultCollision?: EdgeBox | null
  /** 05 소품: the tile grid drawn over the picture. */
  tileSize: number | null
  /** Review pictures the finishing script drew (data: URLs), with their labels. */
  review: { label: string; image: string }[]
  /** 05 아이템: the item is held, so its grip can be set even while it is empty. */
  held?: boolean
  holder?: { name: string; itemId?: string; motions?: string[]; base?: HolderPicture; facings?: Partial<Record<HolderFacing, HolderPicture>> }
  /** 06 자세: the document's cuts, and the confirmed icon's length from its grip to its far end (null: not readable). */
  poseCuts?: { id: string; preview: string; bottom: number }[]
  poseHold?: ItemHold
  iconLength?: number | null
  /** Why the newest draft edit is the finishing values one 「되돌리기」 takes back (its reason), or null when the newest
   * edit is something else or there is none. */
  lastFinishEdit?: string | null
  /** 05 아이템: identifies the edit to compare with alignment-mark moves in the workspace. */
  lastFinishEditId?: string | null
  /** 04 프레임 of an effect: the first cut, kept from the 02 picture and never drawn again. */
  firstCut?: string | null
  /** M33b: 04 프레임 of an effect: every cut with its time, for the time bar, the seam view and the preview stage. */
  effectFrames?: EffectFramesView
  /** M37/M38: 레이어 편집 of a layered prop or effect: the layer document with its pictures (m37 3-5, m38 3-3). */
  layered?: LayeredStageView
  /** W214: the confirmed item this prop was copied from, and its 기준점 in that picture. */
  copiedFrom?: { name: string; version: number; anchor: CellPoint }
  /** W160: absent on layered props and door frames, which have no states. */
  propStates?: PropStatesView
  /** M41: 06 움직임 of a moving tileset (m41-tile-motion.md 1). */
  tileMotion?: TileMotionView
}

// ── 내보내기 묶음 (game-workbench 모양) ─────────────────────

/**
 * Bundle file names per kind. Fixed names, not the production name: renaming an asset does not move files, and the
 * game app renames them to its own folder name (`<asset>.png`) when it installs them.
 */
export const KIND_BUNDLE_FILES = {
  item: { picture: 'item.png', poses: 'item.poses.png', animation: 'item.animation.png', json: 'item.json' },
  prop: { picture: 'prop.png', animation: 'prop.animation.png', json: 'prop.json' },
  effect: { sheet: 'sheet.png', json: 'effect.json' }
} as const

/** `asset.json` of an item, prop or effect bundle: the kind and the production palette. No motions. */
export interface KindAssetJson {
  version: 1
  kind: M6aKind
  palette?: { file: null; colors: string[] }
}

/** `item.json` in the bundle. The game keeps `combat` and fills `poseSet.madeFor`; neither is in the bundle. */
export interface ItemJson {
  size: ItemSize
  grip: [number, number] | null
  hold?: ItemHold
  poseSet?: PoseSetJson
  animation?: { sheet: string; frameCount: number; durations: number[]; loop: boolean }
}

export interface PoseSetJson {
  version: 1
  /** `item.poses.png` in the bundle; the game writes its own `<asset>.poses.png`. */
  sheet: string
  poses: Record<WeaponPose, { cell: number; grip: [number, number]; tip: [number, number]; angle: number }>
}

/** `prop.json` in the bundle, the game's shape as it is. */
export interface PropJson extends ExitFrameFields {
  footprint: [number, number]
  tileSize: number
  anchor: [number, number]
  collision: EdgeBox
  light?: { color: string; radius: number; at: [number, number] }
  exitFrame?: true
  layers?: 1
  /** W160: pictures of the prop's other states, the same canvas, anchor and palette as `prop.png`. Absent for none. */
  states?: Partial<Record<PropState, { file: string }>>
  /** W214: cuts of `prop.png`'s size in one row, played once when the prop is a goal's. It shows `prop.png` otherwise. */
  animation?: { sheet: string; frameCount: number; durations: number[]; loop: false }
}

/** `effect.json` in the bundle: the sheet only. The game keeps `id`, `name`, `description`, `style` and skill links. */
export interface EffectJson {
  sheet: {
    file: 'sheet.png'
    frameWidth: number
    frameHeight: number
    frameCount: number
    /** One per frame, 20–60000 ms. */
    durations: number[]
    loop: boolean
    anchor: { x: number; y: number }
    /** Omitted by older bundles, which use pixel display. */
    display?: 'pixel' | 'smooth'
  }
}

/** Fields `export.json` gains for M6a kinds (bundle version stays 2; `kind` tells the reader what to expect). */
export interface KindExportFields {
  /** Items with poses: the character the poses were made for, so the game can name its own installed folder. */
  madeFor?: { assetId: string; name: string }
}

// ── 새 에셋 만들기 ────────────────────────────────────────

/** `createAsset` (stageSetup.ts) for the M6a kinds. Characters keep `createCharacter`. */
export interface KindAssetRequest {
  scene?: import('./gameScene').SceneSnapshot
  plannedAs?: PlannedAs
  /** Item and effect viewpoint. Other kinds keep the view in their settings. */
  viewpoint?: AssetViewpoint
  /** Saved with the material, then passed back when making the cover from that material. */
  coverPlan?: CoverPlan
  coverFrom?: { materialId: string; plan: CoverPlan }
  legacyCoverPlan?: true
  nativeTiles?: true
  method?: string
  startShape?: StartShape
  startShapeId?: string
  assetInputs?: AssetInputChoice[]
  root: string
  name: string
  request: string
  gameId: string | null
  /** The profile version shown; a different one in the library refuses the request. */
  profileVersion?: number
  /** M26: as `CharacterRequest.palette` (character.ts). */
  palette?: PaletteRef | null
  styleRef?: StyleRef | null
  startingPng?: Uint8Array
  /** W185: a finished material larger than the wall or door cell, shown to the AI that draws it again on the cell's grid. */
  materialReference?: InputVersionRef
  /** W90 토리 ③: another asset's 시안 to start from (its hash checked when copied). */
  startingDesign?: LibraryDesignPick
  propPalette?: InputVersionRef
  settings: KindSettings
  /** M37: a layered prop (m37-layers.md 3-1), refused with `exitFrame`. M38: a layered effect (m38-effect-layers.md 3-1). */
  layered?: LayeredRequest | EffectLayeredRequest
}

// ── M6a-core ──────────────────────────────────────────────

/** Every stage id the M6a kinds add; the stage context accepts these besides the character base. */
export const KIND_STAGE_IDS = [ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, PROP_STATES_STAGE, EFFECT_FRAMES_STAGE, EFFECT_FINISH_STAGE, MATERIAL_FINISH_STAGE, WALL_FINISH_STAGE] as const
export type KindStageId = (typeof KIND_STAGE_IDS)[number]

/**
 * Stages whose draft starts as a copy of the confirmed input when the stage opens, as 04 손질 does: the finishing
 * stages keep the 04 picture, and 04 프레임 starts from the 02 picture. 06 자세 starts from its AI run instead.
 */
export const KIND_DRAFT_FROM_INPUT: readonly string[] = [ITEM_FINISH_STAGE, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, EFFECT_FRAMES_STAGE, EFFECT_FINISH_STAGE, '05-material', '05-wall', DOOR_FINISH_STAGE]

/** Stages that cannot be confirmed until the finishing script has judged this very draft (2-4절). */
export const KIND_JUDGED_STAGES: readonly string[] = [ITEM_FINISH_STAGE, ITEM_POSES_STAGE, PROP_FINISH_STAGE, EFFECT_FINISH_STAGE, MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, WALL_FINISH_STAGE, DOOR_FINISH_STAGE, TILESET_MOTION_STAGE]

const whole = (n: number, min: number, max: number): boolean => Number.isInteger(n) && n >= min && n <= max

/** Why these item settings cannot be made, or null. Shown beside 에셋 만들기 and refused again by the main process. */
export function itemSettingsProblem(item: ItemSettings): string | null {
  if (!ITEM_SIZES.some((size) => size === item.size)) return `아이템 크기는 ${ITEM_SIZES.join(', ')} 가운데 하나로 골라 주세요.`
  if (item.madeFor !== null && !item.held) return '들 캐릭터는 손에 드는 물건일 때만 고를 수 있습니다.'
  return null
}

export function propSettingsProblem(prop: PropSettings): string | null {
  const { cols, rows } = prop.footprint
  if (!whole(cols, 1, 8) || !whole(rows, 1, 8)) return '차지하는 칸은 가로와 세로 1부터 8까지로 적어 주세요.'
  if (!whole(prop.heightAllowance, 0, 8)) return '위쪽 여유는 0부터 8칸까지로 적어 주세요.'
  if (!whole(prop.tileSize, 8, 64)) return '한 칸 크기는 8부터 64px까지로 적어 주세요.'
  if (prop.view === 'quarter' && prop.tileSize % 2) return '쿼터뷰 소품의 한 칸 크기는 짝수로 적어 주세요.'
  if (prop.exitFrame && (cols !== 1 || rows !== 1)) return '바닥 1×1칸 소품만 됩니다. 위쪽 여유는 됩니다.'
  const doorSizeProblem = topExitFrameProblem(prop, propCanvas(prop))
  if (doorSizeProblem) return doorSizeProblem
  if (prop.exitLayer !== undefined) {
    if (prop.exitLayer !== 'floor' || !prop.exitFrame || prop.view !== 'top-down') return '바닥에 눕힘은 위에서 본 방 출구 문틀에서만 고릅니다.'
    if (prop.heightAllowance !== 0) return '바닥에 눕히는 문틀은 위쪽 여유 없이 1×1칸으로 맞춰 주세요.'
  }
  const { exitSide, exitState, exitSet } = prop
  if (exitSide === undefined && exitState === undefined && exitSet === undefined) return null
  if (!prop.exitFrame) return '방 출구 문틀에서만 방향과 상태를 정할 수 있습니다.'
  if (exitSide === 'side-right' && prop.view !== 'top-down') return '오른쪽 문틀은 위에서 본 소품에서만 고릅니다.'
  if (!Object.hasOwn(EXIT_SIDES, exitSide ?? '') || !Object.hasOwn(EXIT_STATES, exitState ?? '') || !exitSet) {
    return '문틀 방향, 상태, 벌 이름을 모두 채워 주세요.'
  }
  if (typeof exitSet !== 'string' || !/^[a-z][a-z0-9_]{1,31}$/.test(exitSet)) return '벌 이름은 영문 소문자로 시작하고 소문자, 숫자, _를 써서 2–32자로 적어 주세요.'
  return null
}

/** `edge`: one frame's longest side. Pixel effects keep 256. */
export function effectSettingsProblem(effect: EffectSettings, edge = 256): string | null {
  if (effect.placement !== undefined && !['ground', 'rise', 'hit'].includes(effect.placement)) return '이펙트가 나타날 자리를 골라 주세요.'
  if (!whole(effect.frameWidth, 8, edge) || !whole(effect.frameHeight, 8, edge)) return `컷 가로와 세로는 8부터 ${edge}칸까지로 적어 주세요.`
  if (!whole(effect.frameCount, 1, 64)) return '컷 수는 1부터 64까지로 적어 주세요.'
  if (!whole(effect.durationMs, 20, 60000)) return '한 컷 시간은 20부터 60000ms까지로 적어 주세요.'
  return null
}

export function kindSettingsProblem(settings: KindSettings): string | null {
  if (settings.kind === 'background') {
    const size = settings.background?.size
    return size && whole(size.width, 1, 4096) && whole(size.height, 1, 4096)
      ? null : '배경의 가로와 세로는 1–4096px이어야 합니다.'
  }
  if (settings.kind === 'ui') {
    const parts = settings.ui?.parts
    return Array.isArray(parts) && parts.length && parts.every((part) => UI_PARTS.includes(part)) ? null : '만들 부분을 하나는 골라 주세요.'
  }
  if (settings.kind === 'item') return itemSettingsProblem(settings.item)
  if (settings.kind === 'prop') return propSettingsProblem(settings.prop)
  if (settings.kind === 'effect') return effectSettingsProblem(settings.effect)
  return tileKindSettingsProblem(settings)
}

/** python `prop_geometry.default_placement`: the collision box a prop starts with, everything below the 위쪽 여유. */
export function defaultPropCollision(prop: PropSettings): EdgeBox {
  const { width, height } = propCanvas(prop)
  const top = prop.heightAllowance * prop.tileSize
  return { x: 0, y: top, width, height: height - top }
}

export function topExitFrameProblem(prop: PropSettings, { width, height }: { width: number; height: number }, anchor?: readonly [number, number]): string | null {
  if (prop.view !== 'top-down' || !prop.exitFrame) return null
  const size = prop.tileSize
  if (width !== size || (height !== size && height !== 2 * size)) {
    return `위에서 본 문틀 그림은 벽과 같은 ${size}×${size}px 또는 ${size}×${2 * size}px로 맞춰 주세요.`
  }
  const x = Math.floor(width / 2)
  if (anchor && (anchor[0] !== x || anchor[1] !== height)) {
    return `위에서 본 문틀의 기준점을 그림 아래 가운데 [${x}, ${height}]에 놓아 주세요.`
  }
  return null
}

/** game-workbench `propCanvas`: the picture size for a prop's footprint, view and height allowance. */
export function propCanvas(prop: PropSettings): { width: number; height: number } {
  const { cols, rows } = prop.footprint
  if (prop.view === 'quarter') {
    return { width: Math.ceil((cols + rows) * prop.tileSize / 2), height: Math.ceil((cols + rows) * prop.tileSize / 4 + prop.heightAllowance * prop.tileSize) }
  }
  return { width: cols * prop.tileSize, height: (rows + prop.heightAllowance) * prop.tileSize }
}

// ── 약속 리뷰 반영 (docs/contracts/m6a-kinds.md 2-5절, 4절) ──────

/**
 * What an AI run's key may change besides reading (`KeyGrant.scope`, src/core/ai/keys.ts). Cell edit tools and
 * `finish_set` both refuse anything outside it before saving. Table in 4절.
 */
export interface RunScope {
  /** Cell edit tools work (still limited to `KeyGrant.cuts` when set). false: refused. */
  cells: boolean
  durations?: boolean
  painted?: { x: number; y: number }[]
  /** A selection made in the editor can change only this layer. */
  layerId?: string
  /**
   * What `finish_set` may change: the item's grip (05), the grip and tip of these poses (06), or nothing. The cut a pose
   * is bound to (`frameId`) is never changed by `finish_set`.
   */
  finish: { kind: 'grip' } | { kind: 'poses'; poses: WeaponPose[] } | null
}

/**
 * The finishing values an AI run changed, on its result screen (`RunResult.finish`, 2-5절). The AI's `finish` goes in
 * whole, and only while the draft's `finish` is still the one the run started from.
 */
export interface FinishChange {
  /** In words: 「잡는 점 (7, 20) → (8, 21)」, 「자세 2개의 점이 바뀜」. */
  text: string
  /** false: the draft's `finish` changed since the run started; `why` says so and only cells can be taken. */
  takeable: boolean
  why: string | null
}
