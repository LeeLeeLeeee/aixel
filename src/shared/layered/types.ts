/**
 * M37 약속: 레이어 문서(레이어를 겹쳐 만드는 움직이는 소품). Plain data only: the window, the main process, the CLI and
 * the bake use these shapes. Explained in docs/contracts/m37-layers.md; that document wins when the two differ.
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

/** One layer. Fields shared by every kind (m37-layers.md 1-4). */
export interface LoopLayer {
  /** `[a-z0-9-]{1,32}`, unique in the document. Also the sheet file name `layers/<id>.png`. */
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
  /** The Codex request text the template filled in; people edit it before sending. Empty for none. */
  prompt: string
  body: LoopLayerBody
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

// ── 화면과 무대 (04-layers, A2 ↔ A3) ─────────────────────────

/** What the 04-layers stage hands the layer editor (`KindPanelView.layered`). */
export interface LayeredStageView {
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
  emptyLayers: string[]
  issues: string[]
}
