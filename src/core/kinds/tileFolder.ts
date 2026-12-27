/**
 * M6b 약속: the run folders between the core and Python for 재질, 타일셋, 벽 세트 (plan 4-7). Python never reads a
 * document. Field names follow game-workbench `spec.json` (`material`, `tileset`, `wall`, `criteria`) and the JSON its
 * tools write, so the ported code reads what it read before. Explained in docs/contracts/m6b-kinds.md 4절.
 *
 * 02–04 run through `python/stage.py` as for characters; its `input.json` gains `fit` (M6a `PictureFit`, widened with
 * `TilePictureFit`) and `kindSpec` (`TileStageSpec`).
 *
 * The 05 modes run through `python/kinds.py <folder>` (M6a's entry), with this folder:
 *
 * ```text
 * <run folder>/
 *   in.json                  TilePyRequest
 *   picture.png              material-start, tileset-start, wall: the confirmed 04 picture (body layers merged, 1×)
 *   island.png               tileset-check: the confirmed 04 island (body layers merged), for the mask colours
 *   swatch.png               material-start: the 02 swatch (the 04 document's reference layer `swatch`), when there is one
 *   tiles/<n>.png            material-check: variant n (1-based) as the 05 draft has it now
 *   sheet/<index>.png        tileset-check: tile `index` as the 05 draft has it now; `sheet/lower.png` for 47
 *   variants/<side>-<n>.png  tileset-check: extra plain tiles per side (`upper`, `lower`), 1-based
 *   motion-pattern.png       tileset-motion: the chosen repeating pattern, when there is one
 *   motion-mask.png          tileset-motion: the painted mask, when already set (null generates one)
 *   materials/<side>.png     tileset-*: first tile of a side's pinned material (side made from a material only), copied
 *                            into the tileset's own blobs when 01 pinned it
 *   actor.png                wall: the chosen actor's confirmed picture, when there is one
 *   out/
 *     result.json            TilePyResult (written last)
 *     checks.json            StageCheck[] (src/shared/stages.ts), `level: 'block'` for blocking checks
 *     tiles/<n>.png          material-start: the variants 05 starts with (n = 1…variants)
 *     sheet/<index>.png      tileset-start: tiles cut from the island, edges evened out; `sheet/lower.png` for 47
 *     variants/<side>-<n>.png tileset-start: plain-inside variants found in the island
 *     motion-mask.png        tileset-motion: mask used for these cuts
 *     motion-cuts.png        tileset-motion: cuts stacked vertically
 *     motion-cuts/<k>.png    tileset-motion: one sheet per cut, numbered from 0
 *     review/island-frames.png, review/river-frames.png: tileset-motion previews, stacked like the sheets
 *     walls.png              wall: high pieces side by side (`TILE_KIND_BUNDLE_FILES.wall.high`)
 *     walls-low.png          wall: low pieces side by side
 *     review/*.png           review pictures named in TilePyResult.review
 * ```
 */

import type { BoxWallGuides, BoxWallSettings, DoorSettings, FrontWallSettings, RepeatDirection, TileBlobRef, TileMotion, TileView, TilesetJson, TilesetLayout, WallSettings } from '../../shared/tileKinds'
import type { TileEdgeValues } from '../../shared/tileEdgeShape'

/**
 * 02 of a material also writes `out/swatch.png` (only when the restored swatch is at least 2×2 tiles). The core puts it
 * in the asset's blobs as the 02 document's reference layer `swatch`. Taking a 03 script result, the core copies these
 * reference layers, same blob, from the 02 version 03 used; 04 inherits them from its 03 version (2-1절).
 */
export const DIRECT_MATERIAL = 'direct-material'
export const CARRIED_REFERENCE_LAYERS = ['swatch', DIRECT_MATERIAL] as const

/**
 * How 02 fits the design for the tile kinds, and which place checks 02, 03 and 04 run (joins M6a `PictureFit`).
 * - `tile`: materials. No placing: the swatch is restored on the known `(tileSize × 2)²` grid (85 % of cells one colour,
 *   5 % ratio slack); the tile window with the lowest seam score becomes the 02 picture, the restored swatch its
 *   reference layer `swatch`. Fully opaque; transparent swatches are refused. 03 maps to the palette only.
 * - `island`: tilesets. The island sample is found inside transparent or one-colour margins and restored to the whole
 *   island canvas (10 % ratio slack, 85 % cell agreement); quarter fills the one missing column at the diamond tips.
 *   Square views fully opaque; quarter opaque inside the diamonds only. 03 maps to the palette only.
 * - `wall`: wall sets. Each piece is read from its slot of the reference frame (game-workbench `kinds/wall.py`
 *   `normalize`); a painted checker background is refused. Alpha must follow the slot silhouettes. 03 maps to the
 *   palette only.
 * - `box-wall` (W95): 「상자 안」 wall sets. No fit: 02 composes the 12 pieces × 4 variants atlas from the confirmed material
 *   in the material's own colours (`python/box_wall.py`); every cell opaque. 03 maps to the palette, the first palette
 *   step of this kind.
 * - `box-door` (W96): a door set's atlas, composed at 02 from the wall set and the leaf material (`python/box_door.py`).
 * No outline checks or outline cleanup for any of these (game-workbench skips them for these kinds).
 */
export type TilePictureFit = 'tile' | 'island' | 'wall' | 'box-wall' | 'box-door'

/** Empty or described lower side. A pinned material is supplied as a picture instead. */
export type TilesetLowerSide = { source: 'words'; description: string; opaque?: true } | { source: 'empty' }

/**
 * W83 E2: the 경계 모양 a 16-piece tileset's pieces were received with (python `tile_shape`, `tile_edge.edge_shape`):
 * its values, `brush` (piece number → one character a pixel) and `band` (허용 띠 px).
 */
export type TileEdgeSpec = TileEdgeValues & { brush: Record<string, string>; band: number }

/** W96: a door set's spec: its cell and states; the wall atlas, the leaf and the floor arrive as pictures. */
type DoorStageSpec = Pick<DoorSettings, 'view' | 'tileSize' | 'states'> & { directArt?: true }
/** A box wall's spec carries its shape and cell size only: the material and the floor arrive as pictures. */
type WallStageSpec = Omit<Extract<WallSettings, { view: 'quarter' }>, 'actor'> | Omit<FrontWallSettings, 'actor'>
  | (Pick<BoxWallSettings, 'view' | 'shape' | 'tileSize' | 'variants'> & { directArt?: true })

/** `input.json.kindSpec` for 02–04 of a tile kind: game-workbench `spec.json` fields as the ported 02 reads them. */
export type TileStageSpec =
  | { kind: 'material'; material: { tileSize: number; repeat: RepeatDirection; variants: number; view: TileView } }
  | { kind: 'tileset'; tileset: { tileSize: number; view: TileView; layout: TilesetLayout; variantPatch: boolean; lower?: TilesetLowerSide; edge?: TileEdgeSpec } }
  | { kind: 'wall'; wall: WallStageSpec }
  | { kind: 'door'; door: DoorStageSpec }

/**
 * - `material-start`: ports the first half of `material_tile.py`, with its two routes. `swatch` (2–5 variants and a
 *   `swatch.png`): cuts the variants from the swatch (windows at least half a tile apart, every self and mixed seam
 *   passing); when fewer than `args.variants` fit together it fails (`failure`, block check `swatchVariants` naming the
 *   count found and the worst mixed seam) and returns no tiles. `drafts` (one variant or no swatch): palette-swap drafts
 *   (`make_variants`). Returns `out/tiles/<n>.png` and where each was cut.
 * - `material-check`: ports the checks of `material_tile.py`. Both routes: size, palette, opaque, variants differ.
 *   `swatch` route (`args.swatch` set): `selfSeams` and `mixedSeams`. `drafts` route: `edges` equal and `seams`
 *   (75th percentile rule). `result.material` is `material.json` without file names.
 * - `tileset-start`: ports the first run of `tileset.py`. Cuts each mask at its first place in the island, evens out
 *   shared edges (union-find, most common colour), finds plain-inside variants. Returns `out/sheet/`, `out/variants/`.
 * - `tileset-check`: ports the checks of `tileset.py`. Size, alpha, palette, masks, every realizable neighbour pair,
 *   variants (same transparent area and border as the side's base tile, different enough inside); `result.tileset` is
 *   `tileset.json`. Mask colours as `material_colours`: the plain upper and lower tiles of `island.png`, plus the colours
 *   of `materials/<side>.png` not seen in the island. A side made from words has no file and uses the island only.
 * - `tileset-motion`: uses the same 05 pieces and material colours (M41 contract 3–4). Bakes cuts and checks
 *   which moving and stationary edges meet.
 * - `wall`: ports `wall.py` without Aseprite. Picture checks, cuts the high and low pieces, seams, the sample room.
 *   W95 box wall: `picture.png` is the atlas, `floor.png` the chosen floor (optional); no pieces are cut.
 */
export type TilePyMode = 'box-material-pattern' | 'material-start' | 'material-check' | 'tileset-start' | 'tileset-check' | 'tileset-motion' | 'wall' | 'door'

export interface TilePySpec {
  kind: 'material' | 'tileset' | 'wall' | 'door'
  /** File stem the ported code writes (`tiles`, `walls`). */
  char: 'tiles' | 'walls' | 'doors'
  material?: { tileSize: number; repeat: RepeatDirection; variants: number; view: TileView }
  /** `variantPatch`: true for every 47-tile tileset (the core sets it), false for 16 (game-workbench `extra_tiles`). */
  tileset?: { tileSize: number; view: TileView; layout: TilesetLayout; variantPatch: boolean; lower?: TilesetLowerSide; edge?: TileEdgeSpec }
  wall?: WallStageSpec
  door?: DoorStageSpec
  criteria: {
    palette: { colors: string[] }
  }
}

export interface TilePyRequest {
  mode: TilePyMode
  /** Hash of the document the folder was written from; echoed in the result, checked before anything is taken in. */
  sourceHash: string
  spec: TilePySpec
  skip?: string[]
  args: {
    /** material-start: how many variants to cut (the request's count, or fewer after 「찾은 2장으로 만들기」). */
    variants?: number
    /** tileset-start: report any differences without changing the accepted contact pixels. */
    keepContacts?: boolean
    /** tileset-motion: the two materials follow the native quarter-view masks. */
    nativeQuarterMask?: true
    /** material-check: where each variant was cut from the swatch (the `swatch` route), or null (the `drafts` route). */
    directMaterial?: boolean
    swatch?: { cut: number; x: number; y: number }[] | null
    /** tileset-check: also judge the masks of these tiles as if turned or mirrored (the 타일 보기 preview). */
    transforms?: { tile: number; rotate: 0 | 90 | 180 | 270; flipX: boolean; flipY: boolean }[]
    /** tileset-check: weights per side (index 0 = the plain tile), or null for the defaults. */
    weights?: { upper: number[]; lower: number[] } | null
    /** Fitted terrain uses low-contrast bedding behind its separate stones. */
    beddingVariants?: Partial<Record<'upper' | 'lower', number>>
    /** The first variants of a side that are the calm bases of a continuous AI pack. */
    calmVariants?: Partial<Record<'upper' | 'lower', number>>
    /** wall: assemble a preview with the present holes marked, without generating export atlases. */
    roomOnly?: boolean
    /** wall (box): only the guide lines of the rim and the foot, no pictures. */
    guidesOnly?: boolean
    boxMaterialScale?: number
    /** box-material-pattern: the confirmed material canvas width. */
    boxMaterialTileSize?: number
    /** tileset-motion: blob refs identify the supplied PNGs and become part of the bake key. */
    motion?: TileMotion
  }
}

export interface TileMotionRunResult {
  motionKey: string
  mask: TileBlobRef
  maskPairs: number
  maskMismatches: TilesetJson['mismatches']
  stillPairs: number
  stillMismatches: TilesetJson['mismatches']
  dropVariants: { upper: number[]; lower: number[] }
  patternSeams: { vertical: number; horizontal: number }
  clampedAlpha: number
  cuts: TileBlobRef[]
  review: { island: 'review/island-frames.png'; river: 'review/river-frames.png' }
}

export interface TilePyResult {
  mode: TilePyMode
  sourceHash: string
  /** All blocking checks passed. Failing ones are in `out/checks.json` with `level: 'block'`. */
  ok: boolean
  /** material-start and box-material-pattern: variant files under `out/` in order, and where each was cut (null when not cut from the swatch). */
  tiles?: { file: string; cut: { x: number; y: number } | null }[]
  /** material-check: game-workbench `material.json` as `material_tile.py` writes it. */
  material?: {
    version: 1
    tileSize: number
    repeat: RepeatDirection
    variants: number
    seams: { edge: 'left' | 'right' | 'top' | 'bottom'; difference: number; inside: number; threshold: number; score: number; ok: boolean; severity: 'pass' | 'warning' | 'fail'; detail?: string }[][]
    mixedSeams?: { axis: 'horizontal' | 'vertical'; from: number; to: number; score: number; severity: 'pass' | 'warning' | 'fail' }[]
  }
  /** tileset-start: tile files by sheet index (`lower` for the 47 lower ground) and variants per side, under `out/`. */
  sheet?: { tiles: string[]; lower: string | null; variants: { upper: string[]; lower: string[] }; harmonized: { changedPixels: number } }
  /** tileset-check: mask failure spans per asked transform, keyed `<tile>:<rotate>:<flipX 0|1>:<flipY 0|1>` (game-workbench `maskTransforms`). */
  maskTransforms?: Record<string, [number, number, number][]>
  /** tileset-check: game-workbench `tileset.json` as `tileset.py` writes it (core fills `lower` and `variants.file`). */
  tileset?: Record<string, unknown>
  /** tileset-motion: bake key, sheet blobs, and edge checks (M41 contract 4). */
  motion?: TileMotionRunResult
  /**
   * wall: the atlas strips under `out/` and the seam list (`05-wall/seams.json`). W95 box wall: `high` is the atlas;
   * its broken joins are in the `boxSeams` check.
   */
  wall?: { high: 'walls.png'; low?: 'walls-low.png'; seams?: { pairs: number; issues: Record<string, unknown>[] } }
  /** W95 box wall, `guidesOnly`: where the rim ends and the foot begins in each piece, [x1, y1, x2, y2] between cell corners. */
  guides?: BoxWallGuides
  /** Review pictures under `out/` with the label the screen shows. */
  review: { file: string; label: string }[]
  /** Same five fields as `python/stage.py` failure.json. */
  failure?: { cause: 'design' | 'size' | 'tool'; result: string; reason: string; judgment: string; next: string }
}
