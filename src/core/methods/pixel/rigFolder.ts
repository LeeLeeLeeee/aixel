/**
 * M5 약속: the files the core puts in a Python run folder for the part rig, and the files Python gives back
 * (plan 4-7). Python never reads the document: the core writes these from the `rig-part` layer, runs
 * `python/rig.py <mode> <folder>`, checks the input is still the version it wrote, and puts the results into the
 * draft as one edit bundle. Shapes keep game-workbench's names (`06-parts/rig.json`, `parts/<부위>.json`, partrig
 * `parts/parts.json`, `parts/<부위>.<모양>.json`, `motions/<동작>.json`) so the moved Python changes little.
 * Explained in docs/contracts/m5-rig.md. Types only; the converters live in `rigFolderIo.ts` (M5-rig).
 */
import type { GuideProblem } from '../../../shared/partGuides'
import type { PartNames } from '../../../shared/partNames'
import type { RigCellMove, RigLookAccepted, RigLookProblem } from '../../../shared/rig'

export type Xy = [number, number]

/** What `python/rig.py` is asked to do. One mode per call; the folder holds `in.json` with the mode's args. */
export type RigPyMode =
  /** 05: skeleton template bones stuck onto the picture's limbs → `out/fit.json`. Keeps an existing fit. */
  | 'propose'
  /** 05: joints drawn over the picture → `out/review/joints-8x.png` (+ one limb at 16x), `out/checks.json`. */
  | 'joints'
  /** 06: cut parts at the joints, apply `moves.json`, fill hidden cells by rule, recompose, check. */
  | 'recut'
  /** 06: fill hidden cells again without cutting (rows painted by hand stay). */
  | 'fill-hidden'
  /** 06: the picture-AI inputs for parts with many hidden cells → `out/draw/<part>-v<n>.{in.png,prompt.txt,in.json}`. */
  | 'draw-hidden'
  /** 06: take only the hidden cells from a drawn picture (`draw/<name>.png`) when visible cells match ≥ 85%. */
  | 'take-drawn'
  /** 06: the pictures the second model looks at (whole, whole-4x, flex-4x) and its prompt; the core asks the model. */
  | 'look-input'
  /** Rig motion: check the plan alone (닿음, 바닥, 디딤 고정, 체중; 알림은 특징·팔다리 보임) → `out/check.json`. */
  | 'plan'
  /** Rig motion: turned shapes for the plan's angles (RotSprite) and placements per cut → partrig data in `out/`. */
  | 'build'
  /** Rig motion: inspect the saved draft’s placements and PNGs against the pinned setup. */
  | 'inspect'
  /** Rig motion: outline cleanup per shape (`docs/asset-rules.md` 7절) → `out/proposals.json`. */
  | 'outline'
  /** 07: fit a drawn direction candidate to the base picture's grid, palette and foot line → `out/<dir>.png`. */
  | 'direction-fit'
  /** 07: height, foot line, margins, palette and outline checks of every drawn direction → `out/checks.json`. */
  | 'direction-check'
  /** Editor: the whole figure with one bone turned by each of `degrees` on top of `rot` (the cut's pose) → `out/turn/<i>.png`, canvas size, 1x. */
  | 'turn'

/**
 * `in.json`. `args` per mode is written next to the mode in docs/contracts/m5-rig.md (3절). `sourceHash` is the
 * hash of the document the folder was written from: the 06 cut moves and 07 directions are inside the document,
 * so one hash covers every input; the core checks it again under the save lock before applying.
 */
export interface RigPyRequest {
  mode: RigPyMode
  /** Hash of the stage version or draft these files were written from; echoed back in `RigPyResult`. */
  sourceHash: string
  args: Record<string, string | number | boolean | string[] | { names: PartNames; slides: boolean } | null>
}

/** `out/result.json`, always written (also on failure) as the last thing Python does. */
export interface RigPyResult {
  ok: boolean
  sourceHash: string
  /** One plain Korean sentence when `ok` is false. */
  error: string | null
  guide_problems?: GuideProblem[]
  /** Files written under `out/`, relative. The core reads only these. */
  files: string[]
}

// ── 06 리그 폴더 (game-workbench 06-parts 모양) ───────────────

/** `rig.json`: game-workbench `06-parts/rig.json` version 1. Written by the core from the layer and the document. */
export interface RigFolderJson {
  version: 1
  /** The asset name; Python only prints it. */
  char: string
  body: 'biped' | 'quadruped' | 'custom' | null
  canvas: Xy
  ground_y: number
  height: number
  /** Parents first. `part`: the part this bone is cut into. */
  bones: { name: string; parent: string | null; pivot: Xy; radius: number; part: string; side?: 'near' | 'far' | 'centre' }[]
  ik: Record<string, { bones: [string, string]; end: Xy; bend: 1 | -1 }>
  /** Draw order back to front; one slot per part. `part` null hides it. */
  slots: { name: string; bone: string; part: string | null; bones: string[]; fx?: boolean }[]
  tips: Record<string, Xy>
  rest: { pivots: Record<string, Xy>; ends: Record<string, Xy> } | null
  thickness?: Record<string, number>
  /** The person's cell moves (stage file `moves.json`), re-applied after every recut. */
  edits: RigCellMove[]
  /** One character per palette colour, `.` transparent. The core makes it from the document palette. */
  symbols: Record<string, string | null>
  /** The setup picture the recomposed parts must equal: `base.png` in a run folder, `../기준그림.png` in a bundle. */
  base: string
}

/** `parts/<part>.json`: where the shape sits in the setup pose and its cells as palette symbols. */
export interface RigFolderPart {
  at: Xy
  rows: string[]
  dither?: Xy[]
}

/** 05 `fit.json`: the fitted cells by name. The core applies it to the skeleton (`RigSkeleton`). */
export interface RigFitJson {
  pivots: Record<string, Xy>
  ends: Record<string, Xy>
  tips: Record<string, Xy>
}

/**
 * 06 `look.json`: the second model is told only part names and asked twice, separately (twice per group of at most
 * four limbs when there are more). A finding becomes a notice when both asks named the same part and kind, or one
 * marked it `visible`; findings in `accepted` are left out with their reason kept.
 */
export interface RigLookJson {
  warnings?: string[]
  /** Hash of the rig layer the pictures were made from. */
  rigHash: string
  /** M29: each part's hash (`lookPartHashes`); a finding turns 「지난 결과」 when its own part changes. Missing before M29: the whole rig. */
  partHashes?: Record<string, string>
  asks: { group: string[]; answers: [string, string] }[]
  problems: RigLookProblem[]
  accepted: RigLookAccepted[]
}

// ── 리그 동작 (partrig 데이터 모양) ──────────────────────────

/** `parts/parts.json` (partrig): the parts in back-to-front `layers` order. */
export interface PartrigPartsJson {
  char: string
  /** Old data only: the `.gpl` palette and the colors file, relative to the data root. Migration checks every
   * symbol's colour against the palette. */
  palette?: string
  colors?: string
  canvas: Xy
  ground_y: number
  facing: 'right' | 'left'
  /** Symbol → `transparent`, `outline` or `<ramp>.<step>` (`stone.2`). The core writes `#rrggbb` for a colour that
   * is in no ramp of the document (aixel documents need not have ramps). */
  symbols: Record<string, string>
  layers: {
    layer: number
    part: string
    tile_size: Xy
    parent: string | null
    attach: string | null
    kind?: 'body' | 'equip' | 'fx'
    base_variant: string
    variants: string[]
    ramps?: string[]
  }[]
}

/**
 * `parts/<part>.<variant>.json` (partrig): one shape. `ref` sits on the parent's anchor; `anchors` hold children.
 * A copy (`from: "<part>.<variant>"`, the far limb copying the near one) takes the source's pixels, and its `ref`
 * and `anchors` when it has none, then `remap` (a symbol, meaning or colour → another); `rows`, if present, must equal the result.
 */
export interface PartrigVariantJson {
  part: string
  variant: string
  tile_size: Xy
  ref?: Xy
  anchors?: Record<string, Xy>
  rows?: string[]
  dither?: Xy[]
  from?: string
  remap?: { from: string; to: string }[]
  /** Degrees this variant was turned from the base (null for base and hand-made variants). The core keeps it as
   * `RigShape.angle`. Not in old partrig files: the core reads it from names like `p035_1` (+35.1°). */
  angle?: number | null
  /** M10e: a foreshortened shape, drawn in the rest direction: an attached cut turns it with its bone. */
  turns?: boolean
}

/** `motions/<tag>.json` (partrig): cuts with placed shapes. `pos` is the shape's top-left on the canvas. */
export interface PartrigMotionJson {
  tag: string
  /** Old partrig files leave out direction and repeat (forward, looping). */
  direction?: 'forward' | 'reverse' | 'ping-pong' | 'ping-pong-reverse'
  repeat?: number
  frames: {
    label: string
    ms: number
    note?: string
    parts: { part: string; variant: string; z: number; anchor: string | null; offset: Xy; pos: Xy }[]
  }[]
}

/**
 * `poses.json`: the one plan file the core writes for `plan` and `build`, in the game-workbench plan shape
 * (`plans/<동작>.json`, the motion check's input). Every cut is in it, in cut order, even when only some are rebuilt
 * (`args.cuts`): Python turns it into rig2d keys itself. `frame` counts from 1; `move` and `ik` are cells as [x, y].
 */
export interface RigPosesJson {
  reconstructed?: true
  tag: string
  loop: boolean
  ground?: 'none'
  slide?: string[]
  support?: string[]
  travel?: number
  hit?: { frame: number; chain: string }
  poses: {
    frame: number
    /** The document's cut id, so results are put back on the right cut. */
    cut: string
    ms: number
    note?: string
    air?: boolean
    turn?: boolean
    wheelPatterns?: Record<string, number>
    hand?: { pose: string; layer: 'back' | 'front' } | null
    rot: Record<string, number>
    world: Record<string, number>
    move: Record<string, Xy>
    ik: Record<string, Xy>
    attach: Record<string, string | null>
    order: Record<string, number>
    fixedParts?: string[]
  }[]
}

/** `colors.json` (partrig): ramps and which ramps each part uses. Read into `PixelDocument.ramps`. */
export interface PartrigColorsJson {
  outline: string
  ramps: Record<string, string[]>
  material_order: string[]
  parts: Record<string, string[]>
  grey_ramps?: string[]
  fx_parts?: string[]
}
