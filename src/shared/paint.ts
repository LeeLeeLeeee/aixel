/** Plain data for the 2D drawing method. See docs/contracts/m8-paint.md. */
import type { ItemSettings, KindAssetRequest, KindSettings, PropJson, EffectJson } from './kinds'
import type { RunAcceptRequest, RunChoice, RunStartRequest } from './runs'

export type PaintStageId = '01-design' | '02-refine' | '03-remove-background' | '04-fit'

export type PaintSettings =
  | Extract<KindSettings, { kind: 'prop' }>
  | { kind: 'item'; item: ItemSettings & { held: false; madeFor: null } }
  | { kind: 'effect'; effect: Extract<KindSettings, { kind: 'effect' }>['effect'] & { frameCount: 1 } }

export interface PaintAssetRequest extends Omit<KindAssetRequest, 'settings'> {
  method: 'paint'
  settings: PaintSettings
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

export interface PaintPngRef {
  hash: string
  ext: 'png'
}

/** Coordinates count tiles, starting at the top left. */
export interface PaintTile extends PaintPoint {
  png: PaintPngRef
}

export interface PaintLayer {
  id: string
  name: string
  visible: boolean
  opacity: number
  blend: 'normal'
  tiles: PaintTile[]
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
  schemaVersion: 1
  canvas: PaintSize
  /** Back to front. */
  layers: PaintLayer[]
  /** null means unrestricted, [] means no selected pixels. */
  selection: PaintTile[] | null
  redrawMask: PaintRedrawMask | null
  /** Set by 04 for props and effects; null for earlier stages and items. */
  layout: PaintLayout | null
}

export interface PaintTileChange extends PaintPoint {
  before: PaintPngRef | null
  after: PaintPngRef | null
}

/** Each variant records enough to apply and undo the change exactly. */
export type PaintChange =
  | {
      type: 'paint-tiles'
      operation: 'brush' | 'eraser' | 'transform' | 'masked-redraw'
      layerId: string
      tiles: PaintTileChange[]
    }
  | { type: 'paint-selection'; before: PaintTile[] | null; after: PaintTile[] | null }
  | { type: 'paint-redraw-mask'; before: PaintRedrawMask | null; after: PaintRedrawMask | null }
  | { type: 'paint-layers'; before: PaintLayer[]; after: PaintLayer[] }
  | { type: 'paint-layout'; before: PaintLayout | null; after: PaintLayout | null }

export interface PaintMaskedRunRequest extends Omit<RunStartRequest, 'task' | 'target' | 'worker' | 'seenDraftHash'> {
  target: RunStartRequest['target'] & { stageId: '02-refine' }
  task: { kind: 'paint-masked'; reason: string }
  worker: { type: 'cli'; choice: RunChoice & { tool: 'claude' | 'codex' } }
  seenDraftHash: string
}

/** Both are fixed when the run starts and bound to its key. */
export interface PaintWriteScope {
  mask: PaintRedrawMask
  bounds: PaintRect
  /** Where the crop sits inside the 1024 × 1024 generator input. */
  generatorBox: PaintRect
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
}

export interface PaintOverlap extends PaintPoint {
  /** Tile x and y. Only the truly overlapping pixels of this tile need a choice. */
  pixels: number
}

export interface PaintRunResult extends Pick<RunAcceptRequest, 'runId' | 'draftHash' | 'aiHash'> {
  kind: 'paint'
  beforePreview: string
  afterPreview: string
  /** The overlap pixels highlighted on a canvas preview. */
  overlapPreview: string | null
  aiPixels: number
  minePixels: number
  overlaps: PaintOverlap[]
  blockedWhy: string | null
}

export interface PaintRunAcceptRequest extends Omit<RunAcceptRequest, 'picks'> {
  kind: 'paint'
  picks: (PaintPoint & { keep: 'mine' | 'ai' })[]
}

/** Paths are relative to the run folder. TS writes input.json; Python writes result.json. */
export type PaintScriptInput =
  | { kind: 'remove-background'; composite: 'in/composite.png'; erase: 'in/erase.png' | null }
  | {
      kind: 'fit'
      layers: { id: string; file: string }[]
      canvas: PaintSize
      sourceBounds: PaintRect
      destination: PaintRect
    }

export type PaintScriptResult =
  | { kind: 'remove-background'; erase: 'out/erase.png' }
  | { kind: 'fit'; layers: { id: string; file: string }[] }
