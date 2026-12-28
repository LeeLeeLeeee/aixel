/** Plain data for the 2D drawing method. See docs/contracts/m8-paint.md. */
import { effectSettingsProblem, kindSettingsProblem, type ItemSettings, type KindAssetRequest, type KindSettings, type PropJson, type EffectJson } from './kinds'
import type { EditorTarget } from './editor'
import type { MethodRunTask, RunAcceptRequest, RunChoice, RunResult, RunStartRequest } from './runs'

export type PaintStageId = '01-design' | '02-refine' | '03-remove-background' | '04-fit'

export const BACKGROUND_PAINT_STAGE = '02-refine'
export const BACKGROUND_FULL_HD = { width: 1920, height: 1080 } as const
/** A game whose screen is this low shows pixel art at 1×: its backgrounds start as pixels (W175). */
const PIXEL_SCREEN_HEIGHT = 540

/** The 16:9 screen of a game that draws in pixels, or null. The profile only knows the height. */
export function pixelScreen(screenHeight: number | undefined): PaintSize | null {
  return screenHeight && screenHeight <= PIXEL_SCREEN_HEIGHT ? { width: Math.round(screenHeight * 16 / 9), height: screenHeight } : null
}

export type PaintSettings =
  | Extract<KindSettings, { kind: 'background' }>
  | Extract<KindSettings, { kind: 'prop' }>
  | { kind: 'item'; item: ItemSettings & { held: false; madeFor: null } }
  | Extract<KindSettings, { kind: 'effect' }>

export interface PaintAssetRequest extends Omit<KindAssetRequest, 'settings'> {
  method: 'paint'
  settings: PaintSettings
}

/** One frame of a 2D effect, longest side. */
export const PAINT_EFFECT_EDGE = 512
export const PAINT_MAX_CANVAS = 4096
/** The game keeps an effect's cuts in one row, and a picture wider than this does not load there. */
const PAINT_ROW_LIMIT = 16384

/** The most cuts an effect of this width can send. */
export function paintCutLimit(frameWidth: number): number {
  return Math.min(64, Math.floor(PAINT_ROW_LIMIT / frameWidth))
}

/** Why this kind cannot be drawn in 2D at all, whatever its sizes. */
export function paintKindProblem(kind: string, settings?: KindSettings): string | null {
  switch (kind) {
    case 'character': return '2D 캐릭터 그림을 게임에 등록하는 방법이 아직 없습니다.'
    case 'material':
    case 'tileset':
    case 'wall': return '타일에 맞춘 이음새와 마스크는 픽셀 방식에서 만듭니다.'
    case 'background':
    case 'prop':
    case 'item':
    case 'effect': break
    default: return '2D 그림으로 만들 수 없는 종류입니다.'
  }
  if (!settings || settings.kind !== kind) return '종류에 맞는 설정을 확인해 주세요.'
  if (settings.kind === 'item' && settings.item.held) return '손에 드는 아이템의 잡는 점과 자세는 픽셀 방식에서 만듭니다.'
  return null
}

export function paintSettingsProblem(kind: string, settings?: KindSettings): string | null {
  const problem = paintKindProblem(kind, settings)
  if (problem || !settings) return problem
  if (settings.kind !== 'effect') return kindSettingsProblem(settings)
  const { effect } = settings
  const limit = paintCutLimit(effect.frameWidth)
  return effectSettingsProblem(effect, PAINT_EFFECT_EDGE) ??
    (effect.frameCount > limit ? `가로 ${effect.frameWidth}px 이펙트는 ${limit}컷까지 보낼 수 있습니다. 컷 수나 가로를 줄여 주세요.` : null)
}

export interface PaintPoint {
  x: number
  y: number
}

export interface PaintSize {
  width: number
  height: number
}

export interface PaintRect extends PaintPoint, PaintSize {}

/** A multi-cut effect is one canvas with its cuts in a grid, from the top left. The document itself holds no cuts. */
export interface PaintCuts {
  count: number
  columns: number
  rows: number
}

/** The grid nearest a square that fits the canvas limit, or null for a one-cut picture. */
export function paintCuts(settings: PaintSettings): PaintCuts | null {
  if (settings.kind !== 'effect' || settings.effect.frameCount === 1) return null
  const { frameWidth, frameHeight, frameCount: count } = settings.effect
  let best: PaintCuts | null = null
  let bestRatio = Infinity
  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns)
    const width = columns * frameWidth
    const height = rows * frameHeight
    const ratio = Math.max(width, height) / Math.min(width, height)
    if (width > PAINT_MAX_CANVAS || height > PAINT_MAX_CANVAS || ratio >= bestRatio) continue
    best = { count, columns, rows }
    bestRatio = ratio
  }
  return best
}

/** One cut on a sheet of any size. Every cut has the same size, also when the grid does not divide the sheet evenly. */
export function paintCutRect(sheet: PaintSize, { columns, rows }: PaintCuts, index: number): PaintRect {
  return {
    x: Math.round((index % columns) * sheet.width / columns), y: Math.round(Math.floor(index / columns) * sheet.height / rows),
    width: Math.floor(sheet.width / columns), height: Math.floor(sheet.height / rows)
  }
}

export interface PaintPngRef {
  hash: string
  ext: 'png'
}

/** Coordinates count tiles, starting at the top left. */
export interface PaintTile extends PaintPoint {
  png: PaintPngRef
}

export interface BackgroundDepth {
  speed: number
  repeat: boolean
  front: boolean
}

export interface PaintLayerSettings {
  depth?: BackgroundDepth
  initialSpeed?: number
  standingY?: number
  /** Adding the line moved this layer to 100%. Removing the line gives this speed back. */
  speedBeforeLine?: number
  id: string
  name: string
  visible: boolean
  opacity: number
  blend: 'normal'
}

export interface PaintLayer extends PaintLayerSettings {
  tiles: PaintTile[]
}

/** The first row that fills most of a layer. Paint uses the same rule, so narrow blades of grass are skipped. */
export function standingRow({ data, width, height }: PaintSize & { data: Uint8Array | Uint8ClampedArray }) {
  for (let y = 0; y < height; y++) {
    let count = 0
    for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 180) count++
    if (count >= width * 0.85) return y
  }
}

export interface PaintRedrawMask {
  layerId: string
  /** Alpha 255 permits a rewrite. Missing or alpha 0 rejects it. */
  tiles: PaintTile[]
}

export type PaintLayout =
  | { kind: 'prop'; anchor: PropJson['anchor']; collision: PropJson['collision']; lightAt: [number, number] | null }
  | { kind: 'effect'; anchor: EffectJson['sheet']['anchor'] }

export interface PaintDocument {
  /** 1: one picture, 2: background layers, 3: layers with a standing line. Apps that would drop the line refuse 3. */
  schemaVersion: 1 | 2 | 3
  pixel?: true
  /** A single reference at its own size. The original game grid stays available for a redraw. */
  originalSize?: true
  exposed?: Record<string, PaintTile[]>
  /** Original visible area, retained for the split comparison. */
  source?: { width: number; tiles: PaintTile[]; precise: boolean }
  canvas: PaintSize
  /** Back to front. */
  layers: PaintLayer[]
  /** null means unrestricted, [] means no selected pixels. */
  selection: PaintTile[] | null
  redrawMask: PaintRedrawMask | null
  /** Set by 04 for props and effects; null for earlier stages and items. */
  layout: PaintLayout | null
  /** Regions of nontransparent pixels lost outside the fitted canvas. */
  clipped?: PaintRect[]
}

/** The editor sends finished tile PNGs. Upload does not change the draft. */
export interface PaintPutTilesRequest {
  target: EditorTarget & { stageId: PaintStageId }
  baseHash: string
  tiles: (PaintPoint & { png: Uint8Array })[]
}

export interface PaintPutTilesResult {
  tiles: (PaintPoint & { png: PaintPngRef | null })[]
}

export interface PaintTileChange extends PaintPoint {
  before: PaintPngRef | null
  after: PaintPngRef | null
}

/** Each variant records enough to apply and undo the change exactly. */
export type PaintChange =
  | { type: 'paint-background'; before: PaintDocument; after: PaintDocument }
  | ({
      type: 'paint-tiles'
      layerId: string
      tiles: PaintTileChange[]
    } & (
      | { operation: 'brush' | 'eraser' | 'masked-redraw' }
      | { operation: 'transform'; source: PaintRect; destination: PaintRect }
    ))
  | { type: 'paint-selection'; before: PaintTile[] | null; after: PaintTile[] | null }
  | { type: 'paint-redraw-mask'; before: PaintRedrawMask | null; after: PaintRedrawMask | null }
  | { type: 'paint-layers'; before: PaintLayerSettings[]; after: PaintLayerSettings[] }
  | { type: 'paint-layer-presence'; index: number; before: null; after: PaintLayer }
  | { type: 'paint-layer-presence'; index: number; before: PaintLayer; after: null }
  | { type: 'paint-layout'; before: PaintLayout | null; after: PaintLayout | null }

export interface PaintDesignRunTask extends MethodRunTask {
  payload: { kind: 'paint-design'; count?: number; fromCandidate?: string; reason?: string }
}

export interface PaintReviewRunTask extends MethodRunTask {
  payload: { kind: 'paint-review'; question?: string }
}

export interface PaintMaskedRunTask extends MethodRunTask {
  payload: {
    kind: 'paint-masked'
    reason: string
    /** Inward blend width in canvas pixels. Default 0, range 0–32. */
    featherPx?: number
  }
}

export interface PaintMaskedRunRequest extends RunStartRequest {
  target: RunStartRequest['target'] & { stageId: '02-refine' }
  task: PaintMaskedRunTask
  worker: { type: 'cli'; choice: RunChoice & { tool: 'claude' | 'codex' } }
  seenDraftHash: string
}

/** Fixed at run start and stored in the method's key scope. */
export interface PaintWriteScope {
  /** The redraw mask intersected with the current selection, if any. */
  mask: PaintRedrawMask
  bounds: PaintRect
  /** Padded crop, clipped to the canvas. */
  sourceBounds: PaintRect
  /** Where sourceBounds sits inside the 1024 × 1024 generator input. */
  generatorBox: PaintRect
  featherPx: number
}

export interface PaintReadRequest {
  /** Read the target layer (or the composite for review) as rows of #rrggbbaa, up to 64 × 64. */
  rect?: PaintRect
}

export interface PaintReadResult {
  baseHash: string
  canvas: PaintSize
  preview: string
  scope: PaintWriteScope | null
  pixels: string[][] | null
  /** Tile preconditions for the entire rewrite scope, including empty tiles. */
  before: (PaintPoint & { png: PaintPngRef | null })[]
}

/** Reads the run's fixed out/candidate-1.png as a square and maps generatorBox back to the canvas. */
export interface PaintApplyMaskedRequest {
  baseHash: string
  before: PaintReadResult['before']
  reason: string
}

export interface PaintApplyMaskedResult {
  hash: string
  changedPixels: number
  beforePreview: string
  afterPreview: string
  alignmentWarning: string | null
}

export interface PaintOverlap extends PaintPoint {
  /** Tile x and y. Only the truly overlapping pixels of this tile need a choice. */
  pixels: number
}

export interface PaintRunDetail {
  /** The overlap pixels highlighted on a canvas preview. */
  overlapPreview: string | null
  aiPixels: number
  minePixels: number
  overlaps: PaintOverlap[]
  blockedWhy: string | null
  alignmentWarning: string | null
}

export interface PaintRunResult extends RunResult {
  detail: PaintRunDetail
}

export interface PaintRunAcceptRequest extends RunAcceptRequest {
  picks: []
  detail: { picks: (PaintPoint & { keep: 'mine' | 'ai' })[] }
}

/** Paths are relative to the run folder. TS writes input.json; Python writes result.json. */
export type PaintScriptInput =
  | ({
      kind: 'remove-background'
      composite: 'in/composite.png'
    } & (
      | { mode: 'keep' }
      | { mode: 'auto'; erase?: 'in/erase.png'; keep?: 'in/keep.png' }
    ))
  | {
      kind: 'fit'
      /** Each file is already cropped to sourceBounds by TypeScript. */
      layers: { id: string; file: string }[]
      canvas: PaintSize
      sourceBounds: PaintRect
      destination: PaintRect
    }

export type PaintScriptResult =
  | {
      kind: 'remove-background'
      /** Alpha 0 retains a pixel, 255 erases it, and intermediate values remove partial coverage. */
      erase: 'out/erase.png'
      /** Background RGB for removing colour spill from partially erased pixels. */
      matte: [number, number, number] | null
    }
  | { kind: 'fit'; layers: { id: string; file: string }[] }

export type PaintScriptPanel =
  | { kind: 'paint-background'; canvas: PaintSize }
  | {
      kind: 'paint-fit'
      /** One cut. `source` is measured inside a cut and covers every cut's picture. */
      canvas: PaintSize; source: PaintRect; destination: PaintRect; layout: PaintLayout | null
      cuts?: PaintCuts & { durationMs: number; loop: boolean }
    }
