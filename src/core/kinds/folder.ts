/**
 * M6a 약속: the run folder between the core and `python/kinds.py` (plan 4-7). Python never reads a document: the
 * core writes PNGs and `in.json`, Python writes `out/`. Field names follow game-workbench's `spec.json`,
 * `item.json`, `prop.json` and `06-poses/poses.json`, so the ported code reads what it read before.
 * Explained in docs/contracts/m6a-kinds.md 3절.
 *
 * ```text
 * <run folder>/
 *   in.json              KindPyRequest
 *   picture.png          item, prop: the confirmed 04 picture (body layers merged, 1×)
 *   sources/<pose>.png   poses-prepare: the AI's drawing of each pose, any size
 *   icon.png             poses-*: the confirmed 05 picture
 *   frames/<pose>.png    poses-outline, poses-check: each pose as the 06 draft has it now
 *   character.png        poses-check, item (madeFor): the character's confirmed picture, for the size check
 *   out/
 *     result.json        KindPyResult (written last)
 *     checks.json        StageCheck[], or {checks, skipped} when a check was skipped
 *     review/*.png       review pictures named in KindPyResult.review
 *     frames/<pose>.png  poses-prepare: each pose converted to the item's cells and palette
 *     proposals.json     poses-outline: Proposal[] (src/shared/stages.ts), one outline cleanup per pose
 * ```
 */

import type { WeaponPose } from '../../shared/kinds'

/**
 * - `item`: ports `tools/make/item.py` without Aseprite. Checks, review sheets and `item.json` for the given grip.
 * - `prop`: ports `prop.py`. Default placement for missing values, suggested collision, light point, checks,
 *   tile-grid review sheets and `prop.json`.
 * - `poses-prepare`: ports `poses.py --prepare`. Converts `sources/<pose>.png` to the item's cells and palette.
 * - `poses-outline`: ports `poses.py --pose P --outline`. Outline cleanup as a proposal, never applied by Python.
 * - `poses-check`: ports the export half of `poses.py`. Pose checks and `item.json` with `poseSet`.
 */
export type KindPyMode = 'item' | 'prop' | 'poses-prepare' | 'poses-outline' | 'poses-check'

/** game-workbench `spec.json` fields the ported code reads. `char` is the file stem it writes (`item`, `prop`). */
export interface KindPySpec {
  kind: 'item' | 'prop'
  char: 'item' | 'prop'
  item?: { size: number; held: boolean }
  /** game-workbench `PropSettings` shape: `footprint` is `[cols, rows]`, `light` is the preset names. */
  prop?: {
    footprint: [number, number]
    tileSize: number
    heightAllowance: number
    shadow: boolean
    view: 'side' | 'top-down' | 'quarter'
    exitFrame?: true
    light?: { color: 'warm' | 'white'; range: 'small' | 'medium' | 'large' }
  }
  criteria: {
    palette: { colors: string[] }
    /** `darkest`: a 1px outline in the darkest palette colour is checked; null: no outline check. */
    outline: 'darkest' | null
  }
}

export interface KindPyRequest {
  mode: KindPyMode
  /** Hash of the document the folder was written from; echoed in the result, checked before anything is taken in. */
  sourceHash: string
  spec: KindPySpec
  skip?: string[]
  args: {
    /** item: the grip to check (pixel cell), or null for 손에 들지 않음 or 아직 고르지 않음. */
    grip?: [number, number] | null
    /** item: test the pose length even if the chosen character has no confirmed picture. */
    madeFor?: true
    /** prop: values already chosen (pixel edges). Missing ones get the default placement. */
    anchor?: [number, number]
    collision?: { x: number; y: number; width: number; height: number }
    lightAt?: [number, number]
    light?: { color: string; radius: number; at: [number, number] } | null
    /** poses-*: the 05 grip, and which poses to handle (all when missing). */
    iconGrip?: [number, number]
    poses?: WeaponPose[]
    /** poses-check: grip and tip per pose (pixel cells). */
    points?: Record<WeaponPose, { grip: [number, number]; tip: [number, number] }>
    /** poses-check, item: the held character's height in pixels, when `character.png` is there. */
    characterHeight?: number
  }
}

export interface KindPyResult {
  mode: KindPyMode
  sourceHash: string
  /** All blocking checks passed. Failing ones are in `out/checks.json` with `level: 'block'`. */
  ok: boolean
  /** item, poses-check: game-workbench `item.json` as written (poses-check adds `poseSet` without `madeFor`). */
  item?: { size: number; grip: [number, number] | null; poseSet?: { poses: Record<WeaponPose, { cell: number; grip: [number, number]; tip: [number, number]; angle: number }> } }
  /** prop: game-workbench `prop.json` as written, or null when the anchor or box is invalid (it then writes none). */
  prop?: {
    footprint: [number, number]
    tileSize: number
    anchor: [number, number]
    collision: { x: number; y: number; width: number; height: number }
    light?: { color: string; radius: number; at: [number, number] }
    exitFrame?: true
  } | null
  /** prop: the box from the lowest three opaque rows (`prop_preview.suggested_collision`), never applied by Python. */
  suggestedCollision?: { x: number; y: number; width: number; height: number } | null
  /** poses-prepare: converted pose pictures under `out/`, by pose. */
  frames?: Partial<Record<WeaponPose, string>>
  /** Review pictures under `out/` with the label the screen shows (`4배 · 어두운 바탕 · 기준점과 영역`). */
  review: { file: string; label: string }[]
  /** Set when the mode could not finish; same fields as `python/stage.py` failure.json. */
  failure?: { cause: 'design' | 'size' | 'tool'; result: string; reason: string; judgment: string; next: string }
}
