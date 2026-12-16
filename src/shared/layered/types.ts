/**
 * M37 약속: 레이어 문서(레이어를 겹쳐 만드는 움직이는 소품). Plain data only: the window, the main process, the CLI and
 * the bake use these shapes. Explained in docs/contracts/m37-layers.md; that document wins when the two differ.
 * M38 adds the layered effect (`anchor`, `play`, effect templates, `LayeredEffectJson`), explained in
 * docs/contracts/m38-effect-layers.md.
 *
 * Units: pixels for every position and size, milliseconds for every time. Positions are canvas pixels from the
 * top-left of the prop canvas (`propCanvas`), and may be negative or past the canvas.
 */

import type { EffectLayer } from '../effects/types'

/** A picture in the asset's blob store (core `BlobRef`): sha256 hex and file extension, always `png` here. */
export interface LayerBlob {
  hash: string
  ext: 'png'
}

/** The four layer kinds (m37-layers.md 1-2). */
export type LoopLayerKind = 'still' | 'frames' | 'scroll' | 'values'

export type LayerBlend = 'normal' | 'add'

export type ScrollDirection = 'down' | 'up' | 'left' | 'right'

/** 정지: one picture. `base` layers are the stage document's own picture (m37-layers.md 1-3). */
export interface StillBody {
  kind: 'still'
  /**
   * The picture, or null while the layer is empty. On a `base` layer in 04-layers it is always null: the base is the
   * pixel document's own cells. 05-prop and later carry it as a blob.
   */
  image: LayerBlob | null
  /** The box the picture fills. A `base` layer's box is the canvas. */
  width: number
  height: number
}

/** One cut of a frames layer: a picture of the layer's box and its time. */
export interface LayerCut {
  image: LayerBlob
  /** 20–60000 ms, as the game accepts. */
  durationMs: number
}

/** 프레임: cuts played in order, the last cut followed by the first. Empty `cuts` = the layer is empty. */
export interface FramesBody {
  kind: 'frames'
  width: number
  height: number
  cuts: LayerCut[]
}

/**
 * 흐르는 그림: a seamless pattern tile laid over the layer's box and slid one way; the mask cuts what shows. One loop =
 * the pattern moving its own length (height for up/down, width for left/right), so the loop joins by itself.
 */
export interface ScrollBody {
  kind: 'scroll'
  /** The layer's box; the mask has this size. */
  width: number
  height: number
  /** A full tile (no transparent cells), or null while empty. */
  pattern: LayerBlob | null
  patternWidth: number
  patternHeight: number
  /** Opaque = shows, transparent = hidden, same size as the box. null = the whole box shows. */
  mask: LayerBlob | null
  direction: ScrollDirection
  /** 1–256 px per second. */
  pxPerSec: number
}

/**
 * 값: the M33 value layers, fired again every `everyMs`. The seed of a firing goes round every `variants` firings, so
 * the loop is `everyMs × variants` and joins by itself (m37-layers.md 2-2).
 */
export interface ValuesBody {
  kind: 'values'
  /** M33 layers as they are. Their offsets are from the layer's x, y. */
  layers: EffectLayer[]
  /** 20–10000 ms. */
  everyMs: number
  /** 1–16. */
  variants: number
  /** Base seed of the first firing; firing k uses `seed + (k mod variants)`. */
  seed: number
}

export type LoopLayerBody = StillBody | FramesBody | ScrollBody | ValuesBody

/** M38 「얼마나 트나」 (m38-effect-layers.md 2절): once, until the cast ends, or for a time (100–60000 ms). */
export type EffectLasts = 'once' | 'cast' | { ms: number }

/** M38: how an effect layer plays in the game (m38-effect-layers.md 1-1). Effect documents only. */
export interface EffectLayerPlay {
  lasts: EffectLasts
  /** 0–10000 ms after the event. */
  delayMs: number
  /** `anchor` = follows the attach point every frame; `world` = stays where it started. */
  follow: 'world' | 'anchor'
  /** Drawn behind the attacker. */
  behind: boolean
}

/** M38: layer id of an effect document. Also the game's layer id, so it starts with a lowercase letter. */
export const EFFECT_LAYER_ID_PATTERN = '^[a-z][a-z0-9-]{0,31}$'

/** One layer. Fields shared by every kind (m37-layers.md 1-4). */
export interface LoopLayer {
  /**
   * `[a-z0-9-]{1,32}`, unique in the document. Also the sheet file name `layers/<id>.png`. Effect documents use
   * `EFFECT_LAYER_ID_PATTERN` (m38-effect-layers.md 1-2).
   */
  id: string
  /** Shown name, 1–40 characters. */
  name: string
  /** The picture is the stage's own pixel picture (바탕). At most one per document, and it is a still layer. */
  base?: true
  /** Hidden in the preview only. Hidden layers are still baked and sent (m37-layers.md 1-4). */
  hidden?: true
  blend: LayerBlend
  /**
   * still, frames, scroll: top-left of the layer's box. values: the point the M33 layers fire from.
   * Canvas pixels, integers, negative allowed.
   */
  x: number
  y: number
  /** Where the loop starts at time 0, 0 to loop length − 1 ms. Ignored by still layers. */
  phaseMs: number
  /** 0.5–2. Ignored by still layers. */
  speed: number
  /** Spatial scale around x/y for an effect layer. Omitted means 1. */
  scale?: number
  /** The Codex request text the template filled in; people edit it before sending. Empty for none. */
  prompt: string
  body: LoopLayerBody
  /** M38: effect documents only, required on every layer there; absent (and refused) on props. */
  play?: EffectLayerPlay
}

/**
 * The layered document. Kept as `PixelDocument.layered` of the 04-layers and 05-prop stages and changed only by value
 * edits on `['layered']`, as `finish` is.
 */
export interface LayeredDoc {
  version: 1
  /** `propCanvas(settings)`, never changed after the stage opens. */
  canvas: { width: number; height: number }
  /** Front first: `layers[0]` is drawn last (on top). */
  layers: LoopLayer[]
  /**
   * M38: effect documents only, required there: the point placed on the attach point, canvas pixels, integers,
   * −1024–2048 (m38-effect-layers.md 1-1). Absent (and refused) on props.
   */
  anchor?: { x: number; y: number }
}

/** Prop templates (m37-layers.md 5절). `empty` = only the base layer. */
export const LAYERED_TEMPLATES = ['waterfall', 'torch', 'campfire', 'fountain', 'flag', 'empty'] as const
export type LayeredTemplate = (typeof LAYERED_TEMPLATES)[number]

/** `kind-request.json` field of a layered prop (m37-layers.md 3-1). Absent on one-picture props. */
export interface LayeredRequest {
  template: LayeredTemplate
  /**
   * 내가 만든 템플릿 (library `prop-templates/<id>.json`): its layers fill 04-layers instead of `template`'s, with the
   * pictures left empty (image null, cuts [], pattern and mask null). `template` is then `empty`.
   */
  own?: { id: string; name: string; layers: LoopLayer[] }
}

/** M38 effect templates (m38-effect-layers.md 7절). `empty` = no layer. Never mixed with `LAYERED_TEMPLATES`. */
export const EFFECT_LAYERED_TEMPLATES = ['magic-circle', 'explosion', 'empty'] as const
export type EffectLayeredTemplate = (typeof EFFECT_LAYERED_TEMPLATES)[number]

/**
 * M38: `kind-request.json` field of a layered effect (m38-effect-layers.md 3-1). E2 widens `KindRequestFile.layered`
 * and `KindAssetRequest.layered` to `LayeredRequest | EffectLayeredRequest`, told apart by `settings.kind`.
 */
export interface EffectLayeredRequest {
  template: EffectLayeredTemplate
  /** 내 이펙트 템플릿 (library `effect-templates/<id>.json`), pictures emptied; `template` is then `empty`. */
  own?: { id: string; name: string; anchor: { x: number; y: number }; canvas: { width: number; height: number }; layers: LoopLayer[] }
}

// ── 화면과 무대 (04-layers, A2 ↔ A3) ─────────────────────────

/** What the 04-layers stage of a layered prop hands the layer editor (`KindPanelView.layered`). */
export interface PropLayeredStageView {
  kind: 'prop'
  doc: LayeredDoc
  /** data: URL of every blob the document names, by hash. */
  images: Record<string, string>
  /** data: URL of the stage's own pixel picture (the base layer). */
  base: string
  /** The document palette (`#rrggbb`): value colours are picked from it. */
  palette: string[]
  /** Prop settings the floor grid needs. */
  tileSize: number
  view: 'side' | 'top-down' | 'quarter'
  footprint: { cols: number; rows: number }
  /** Saved versions of this stage for 판 비교: version number and its document. Newest first. */
  versions: { version: number; doc: LayeredDoc; images: Record<string, string>; base: string }[]
}

/**
 * M38: what the 04-layers stage of a layered effect hands the layer editor (m38-effect-layers.md 3-3). No base, floor
 * or footprint: the editor shows the document on `EffectStageHost`, which reads its characters and tiles itself.
 */
export interface EffectLayeredStageView {
  kind: 'effect'
  undoId: string | null
  redoId: string | null
  /** Has `anchor`, and `play` on every layer. */
  doc: LayeredDoc
  images: Record<string, string>
  palette: string[]
  versions: { version: number; doc: LayeredDoc; images: Record<string, string> }[]
}

/** M38: the two kinds of layer editor input. E2 widens `KindPanelView.layered` from `PropLayeredStageView` to this. */
export type LayeredStageView = PropLayeredStageView | EffectLayeredStageView

// ── 이펙트 묶음 (effect.json, M38) ────────────────────────

/** A sheet of a layered effect: cells in one row, `layers/<layer id>.png` (m38-effect-layers.md 5-2). */
export interface EffectLayerSheetJson {
  file: `layers/${string}.png`
  frameWidth: number
  frameHeight: number
  /** 1–64. */
  frameCount: number
  /** One per cell, 20–60000 ms. */
  durations: number[]
  /** false when `lasts` is `once`, true otherwise. */
  loop: boolean
  /** The layer's attachment point in cell pixels, measured from the cell's top-left. −1024–2048, may be outside. */
  anchor: { x: number; y: number }
}

/** A sheet layer aixel baked (still, frames, scroll, values that fire again). */
export interface EffectSheetLayerJson {
  style: 'sheet'
  /** The layer id (`EFFECT_LAYER_ID_PATTERN`); the file is `layers/<id>.png`. */
  id: string
  sheet: EffectLayerSheetJson
  trigger: 'inherit'
  delayMs: number
  follow: 'world' | 'anchor'
  /** Negative behind the attacker, zero or positive in front. */
  order: number
  /** Game placement relative to the attachment point, in facing coordinates. */
  offsetX: number
  offsetY: number
  scale: number
  lasts: EffectLasts
  /** Only `'add'` is written; absent = normal. */
  blend?: 'add'
}

/** A value layer sent as it is (a `once` value layer), the game bakes it. `hidden` is never written. */
export type EffectValueLayerJson = EffectLayer & { blend?: 'add' }

/** `effect.json` of a layered effect bundle (m38-effect-layers.md 5-2). Same `version: 2` file as value effects. */
export interface LayeredEffectJson {
  version: 2
  id: string
  name: string
  description: string
  /** At least one sheet layer; a document with none is sent as a value effect. */
  layers: (EffectSheetLayerJson | EffectValueLayerJson)[]
}

// ── 묶음 (layers/layers.json) ──────────────────────────────

/** One entry of `layers/layers.json` (m37-layers.md 4-3). */
export interface LayerSheetJson {
  id: string
  name: string
  /** `layers/<id>.png`, relative to the bundle (and to the installed asset folder). */
  file: string
  cellWidth: number
  cellHeight: number
  /** Cells per row of the sheet; rows = ceil(frameCount / columns). */
  columns: number
  frameCount: number
  /** One per cell, 20–60000 ms. A still layer has one cell and `[1000]`. */
  durations: number[]
  /** Top-left of a cell on the canvas, integer pixels, negative allowed. */
  x: number
  y: number
  blend: LayerBlend
  /** 0 = back. Draw in rising order. */
  order: number
}

export interface LayersJson {
  version: 1
  canvas: { width: number; height: number }
  layers: LayerSheetJson[]
}

/** Checks and actual baked first cut for the selected game, before publishing the bundle. */
export interface LayeredSendPreview {
  picture: string
  canvas: LayersJson['canvas']
  rows: {
    id: string
    name: string
    kind: LoopLayerKind
    frameCount: number
    blend: LayerBlend
    hidden: boolean
    /** Furthest distance a sheet cell extends beyond the prop canvas. */
    outside: number
    /** Scroll tile edges perpendicular to the direction of travel. */
    edgeDifferences?: number
  }[]
  adjusted: { name: string; count: number; picture?: string }[]
  emptyLayers: { name: string; kind: LoopLayerKind }[]
  issues: string[]
  roomWarning?: string
}
