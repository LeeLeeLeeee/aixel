/**
 * M6b 약속: 에셋 입력 연결 (plan 4-5 「다른 에셋의 결과를 입력으로 받을 수 있습니다」, 3d-structure.md 8절).
 * One asset's confirmed version used as another asset's input, pinned by asset id, stage, version and hash, with the
 * same 앞이 바뀜 as stages of one asset. Plain data only. Explained in docs/contracts/m6b-kinds.md 3절.
 *
 * Two shapes travel between assets:
 * - `picture`: one still picture and its palette (a material's first tile → a tileset).
 * - `picture-set`: the result list of a set of pictures (directions × frames with times). A single semi-transparent
 *   PNG is a set of one direction and one frame. 3D renders (M9) and imported sets (M6b) both give this shape, and the
 *   pixel stages read it without pixel code knowing where it came from.
 */

import type { InputVersionRef, StageId } from './stages'

// ── 방향과 그림 세트 ───────────────────────────────────────

/**
 * Direction ids of the game's direction sets (`top-down`: e s n w, `quarter`: se ne sw nw), plus `single` for a set
 * with no direction (a side view or one picture). Same letters as M5 `DIRECTIONS`; merged with it after M5.
 */
export type PictureSetDirection = 'e' | 's' | 'n' | 'w' | 'se' | 'ne' | 'sw' | 'nw' | 'single'

export interface PictureSetFrame {
  /** PNG in the source asset's `blobs/`. Any alpha (0–255): the receiving method decides what to do with it. */
  blob: { hash: string; ext: 'png' }
  /** 20–60000 ms, as the game's `durations`. */
  durationMs: number
  /** For a render: the clip time the frame was taken at, in ms. null for pictures made or imported by hand. */
  takenAtMs: number | null
}

/**
 * The result list of a picture set (3d-structure.md 8절 「결과 목록」). Every frame of every direction has the same
 * canvas and the same anchor, so frames play without shaking.
 */
export interface PictureSet {
  schemaVersion: 1
  /** Game view the set was made for, or null when unknown (a single imported picture). */
  view: 'side' | 'top-down' | 'quarter' | null
  /** The default direction for choosing a receiving asset's 01 picture. Must be one of `directions`. */
  baseDirection: PictureSetDirection
  canvas: { width: number; height: number }
  /** The ground point in canvas pixels (the feet of a character), or null when the set has none. */
  anchor: { x: number; y: number } | null
  loop: boolean
  /** In the set's own order; each direction at most once. Every direction has the same frame count. */
  directions: { id: PictureSetDirection; frames: PictureSetFrame[] }[]
}

/**
 * The folder `aixel import-set` and 새 에셋 > 가져온 그림 세트 read: `set.json` (this shape) beside the PNGs. A single
 * PNG without `set.json` becomes `{ baseDirection: 'single', directions: [{ id: 'single', frames: [that PNG, 100 ms] }] }`.
 */
export interface PictureSetFile {
  schemaVersion: 1
  view: PictureSet['view']
  baseDirection: PictureSetDirection
  anchor: PictureSet['anchor']
  loop: boolean
  /** Paths relative to `set.json`. Canvas is read from the PNGs and must be the same for all of them. */
  directions: { id: PictureSetDirection; frames: { file: string; durationMs: number; takenAtMs?: number }[] }[]
}

/**
 * What the receiving asset chose from a set (3d-structure.md 8절 「받는 에셋은 선택한 방향과 프레임도 기록합니다」).
 * Times are copied so the receiving side keeps them even if it reads only the pick.
 */
export interface PictureSetPick {
  /** The direction and cut its 01 starts from. */
  design: { direction: PictureSetDirection; frame: number }
  /** Directions and frames the receiving asset uses later (07 방향 references, motion cut times). Frame = index in the set. */
  directions: { id: PictureSetDirection; frames: { frame: number; durationMs: number }[] }[]
  loop: boolean
}

export function pickPictureSet(set: PictureSet, pick: PictureSetPick): PictureSetPick {
  const frameAt = (id: PictureSet['baseDirection'], frame: number) => {
    const picture = Number.isSafeInteger(frame) && frame >= 0 ? set.directions.find((row) => row.id === id)?.frames[frame] : undefined
    if (!picture) throw new Error(`새 판에 ${id} ${frame + 1}번째 컷이 없습니다. 방향과 컷을 다시 골라 주세요.`)
    return picture
  }
  frameAt(pick.design.direction, pick.design.frame)
  if (!pick.directions.length || new Set(pick.directions.map(({ id }) => id)).size !== pick.directions.length) {
    throw new Error('쓸 방향을 중복 없이 골라 주세요')
  }
  const directions = pick.directions.map(({ id, frames }) => {
    if (!frames.length || new Set(frames.map(({ frame }) => frame)).size !== frames.length) throw new Error('쓸 컷을 중복 없이 골라 주세요')
    return { id, frames: frames.map(({ frame }) => ({ frame, durationMs: frameAt(id, frame).durationMs })) }
  })
  return { design: pick.design, directions, loop: set.loop }
}

// ── 넘기는 것 ──────────────────────────────────────────────

/** What a source asset's confirmed version gives another asset. The source's drawing method makes it. */
export type AssetOutput =
  | { shape: 'picture'; picture: { hash: string; ext: 'png' }; width: number; height: number; palette: string[] }
  | { shape: 'picture-set'; set: PictureSet }

// ── 받는 자리 ──────────────────────────────────────────────

/**
 * A place a stage takes another asset's output (`KindEntry.assetInputs`, m6b-kinds.md 3-1절).
 * - tileset: `upper`, `lower` on 01 디자인, shape `picture`, kind `material`, only when that side is `asset`.
 * - any pixel asset: `design` on 01 디자인, shape `picture-set`, optional (디자인 입력).
 */
export interface AssetInputSlot {
  id: string
  /** `위 재질`, `아래 재질`, `디자인 입력`. */
  label: string
  /** The receiving stage that pins the version (its draft and versions list it in `inputs`). */
  stageId: StageId
  shape: AssetOutput['shape']
  /** Source kinds allowed; empty = any kind. */
  kinds: string[]
  required: boolean
}

export interface AssetOutputChoice {
  assetId: string
  name: string
  kind: string
  version: InputVersionRef | null
  output: AssetOutput | null
  propPalette?: string[]
  /** Highest edge density among the variants of this confirmed material version. */
  materialEdgeDensity?: number
  /** W85: the game the asset was made for (null: 프로필 없음), and a material's view (W95: a tileset's too), so a tileset's material list can say whose it is. */
  gameId?: string | null
  view?: 'side' | 'top-down' | 'quarter'
  /** W96: a 「상자 안」 wall set's cell, so 문틀 벌 lists only those. */
  /** A 「상자 안」 wall set: its cell and view (a door set takes a wall set of its game's view). */
  boxWall?: { tileSize: number; view: 'top-down' | 'quarter' }
  /** W96: the set name of a door set or a door frame prop, so a new one does not take it. */
  exitSet?: string
}

/**
 * What 새 에셋 chose for a slot, for any pixel asset (characters too). Stored in `assets/<assetId>/asset-inputs.json`
 * (`AssetInputsFile`), not in the request files. The receiving stage pins `version` (not the newest) when it first
 * uses the source, so a pick made on v1 is used with v1; a newer version shows as 앞이 바뀜 from the start (3-2절).
 */
export interface AssetInputChoice {
  slot: string
  assetId: string
  /** The confirmed source version the person chose from its export stage. */
  version: InputVersionRef
  /** Only for `picture-set` slots: chosen from `version`. */
  pick?: PictureSetPick
  /** The source's name when chosen, for the 「찾을 수 없습니다」 line once the source is gone. */
  name?: string
}

/** `assets/<assetId>/asset-inputs.json`: written once at 새 에셋 when the person chose any input; missing = none. */
export interface AssetInputsFile {
  schemaVersion: 1
  choices: AssetInputChoice[]
}

/** An other-asset input a 01 candidate was made from, shown under the candidate (「위 재질 돌바닥 v1」). */
export interface CandidateAssetInput {
  slot: string
  label: string
  source: { assetId: string; name: string }
  version: number
}

/** One slot as the stage screen shows it (`StageView.assetInputs`). */
export interface AssetInputView {
  slot: string
  label: string
  source: { assetId: string; name: string; kind: string } | null
  /** The version this stage's latest version or draft was made from; null before the stage first used it. */
  used: InputVersionRef | null
  /** The newest confirmed export version of the source; null when it has none (or the source is gone). */
  latest: InputVersionRef | null
  pick: PictureSetPick | null
  /** Why the input cannot be read, in words (「입력 에셋 「돌바닥」을 찾을 수 없습니다」), or null. */
  problem: string | null
}

/**
 * 앞이 바뀜 for another asset's version. Joins `UpstreamChange` (stages.ts) after M6a: cells are not compared
 * (different canvases), so `changedCells` is empty and this says what moved in words.
 */
export interface AssetUpstream {
  slot: string
  source: { assetId: string; name: string }
  /** 「재질 「돌바닥」 v3 → v4」. */
  text: string
}

// ── 확정의 까닭 ────────────────────────────────────────────

/**
 * Stored on the confirmed version (`VersionFile.confirmNote`) when a person confirms past failing checks the stage
 * allows (`REASON_CONFIRMABLE_CHECKS`): the reason they wrote and those checks' ids. Not part of the document hash.
 */
export interface ConfirmNote {
  reason: string
  checks: string[]
}
