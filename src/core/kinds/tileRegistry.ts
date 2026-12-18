/**
 * M6b 약속: how 재질, 타일셋, 벽 세트 join the M6a kind registry, and the base seams for 에셋 입력 연결.
 * Types only in the contract step; M6b-core fills the entries, M6b-tools adds `exportFiles`.
 * Explained in docs/contracts/m6b-kinds.md 1절, 3절.
 */

import type { AssetHandle } from '../asset'
import type { BlobRef } from '../blobs'
import type { MethodContext, MethodExport } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import type { GameProfile } from '../profile'
import type { AssetPaletteSnapshot } from '../../shared/palettes'
import type { InputRef, VersionFile } from '../stage'
import type { KindId } from '../../shared/kinds'
import type { AssetInputSlot, AssetOutput, ConfirmNote, PictureSetPick } from '../../shared/assetInputs'
import type { StageDefaults, StageGraph, StageId } from '../../shared/stages'
import type { TileKind, TileKindSettings, TilesetExportFields } from '../../shared/tileKinds'
import type { PictureFit } from './registry'
import type { TilePictureFit } from './tileFolder'

type Includes<Wide, Narrow> = [Narrow] extends [Wide] ? true : false
/** Fails to compile if a tile kind is not a kind the base knows. */
export const TILE_KINDS_KNOWN: Includes<KindId, TileKind> = true

/**
 * `assets/<assetId>/kind-request.json` of a tile kind. Same file and fields as M6a's `KindRequestFile`; `settings` and
 * `fit` take the tile shapes. Chosen inputs live in `asset-inputs.json` for every pixel asset (3-1절), not here.
 * After M6a is merged the two types become one (1-2절).
 */
export interface TileKindRequestFile {
  schemaVersion: 1
  request: string
  settings: TileKindSettings
  defaults: StageDefaults
  fit: TilePictureFit
  profile: GameProfile | null
  references: { name: string; blob: BlobRef }[]
  /** M26: the library palette the asset was made with (`KindRequestFile.palette`). */
  palette?: AssetPaletteSnapshot
}

/** One tile kind in the registry. Same members as M6a's `KindEntry` plus `assetInputs`. */
export interface TileKindEntry {
  kind: TileKind
  /** Canvas (tileKinds.ts `materialCanvas`, `tilesetCanvas`, `wallSlots`), palette and `fit`. Throws on settings out of range. */
  defaults(settings: TileKindSettings, profile: GameProfile | null): StageDefaults & { fit: TilePictureFit }
  graph(asset: AssetHandle, request: TileKindRequestFile): StageGraph
  /** Always the kind's 05 stage. */
  exportStage(request: TileKindRequestFile): StageId
  /** The slots the kind's stages take from other assets, from the request alone (tileset: `upper`, `lower` sides made from a material). */
  assetInputs(request: TileKindRequestFile): AssetInputSlot[]
  exportFiles(asset: AssetHandle, version: VersionFile<PixelDocument>): Promise<MethodExport & { exportFields: Partial<TilesetExportFields> }>
}

/** The part M6b-core fills; `exportFiles` comes from M6b-tools (`src/core/kinds/tileExport.ts`). */
export type TileKindStages = Omit<TileKindEntry, 'exportFiles'>

// ── 에셋 입력 연결: 바탕의 연결부 ───────────────────────────

/**
 * An input pinned from another asset. Stored in `DraftOrigin.inputs` and `VersionFile.inputs` beside same-asset
 * inputs; it is an `InputRef` with the slot it fills and, for picture sets, what was picked. `stageId` is the source's
 * export stage at pinning time.
 */
export interface AssetInputRef extends InputRef {
  slot: string
  pick?: PictureSetPick
}

export function isAssetInputRef(input: InputRef): input is AssetInputRef {
  return 'slot' in input && typeof input.slot === 'string'
}

/**
 * The drawing-method seam for giving another asset a version's output (plan 4-2 「에셋 사이의 입력 연결」). Becomes an
 * optional member of `DrawingMethod` (method.ts) in M6b-core. Pixel gives `picture` (the first cut's body and the
 * palette); the picture-set method gives `picture-set`; 3D (M9) gives `picture-set` from its render version.
 */
export interface MethodOutput<D> {
  output(doc: D, ctx: MethodContext): Promise<AssetOutput>
}

/**
 * The drawing-method seam for a method that decides its own stages (plan 4-2: the picture-set method's one import
 * stage, 3D's 모델 → 재질 → 조명과 카메라 → 렌더). Pixel keeps the kind's graph. Optional member of `DrawingMethod`.
 */
export interface MethodGraph {
  graph(asset: AssetHandle): StageGraph
}

/** The confirm call gains the reason for confirming past reason-confirmable checks; stored as `VersionFile.confirmNote`. */
export interface ConfirmWithNote {
  seenHash: string
  note: ConfirmNote | null
}

/**
 * The key that pairs a used input with its newest version, the 앞이 바뀜 entry, the keep/restart answer and the next
 * run's input (3-2절): the stage id for an input of the same asset, `slot:<slot>` for another asset's. So a tileset whose
 * upper and lower sides are the same material still has two inputs. `UpstreamChange.key` and the second argument of
 * `chooseUpstream` carry it.
 */
export function inputKey(input: InputRef): string {
  return isAssetInputRef(input) ? `slot:${input.slot}` : input.stageId
}

/** `assets/<assetId>/asset-inputs.json` (`AssetInputsFile`, assetInputs.ts). */
export const ASSET_INPUTS_FILE = 'asset-inputs.json'

/**
 * Opens another asset's pinned version (3-2절). `readPinned` keeps opening the same asset's pixel versions only. This
 * opens the source in the same library, reads the version with the source's own drawing method (`meta.method`), checks
 * the hash and returns that method's `output`. Blob hashes in the output are the source's; a receiving asset copies a
 * PNG into its own `blobs/` before a document, candidate or version refers to it.
 */
export type ReadAssetOutput = (libraryRoot: string, ref: AssetInputRef) => Promise<{ source: AssetHandle; output: AssetOutput }>

/**
 * What a 01 candidate records beside its picture (`CandidateRecord.inputs`, state.ts, 3-2절): the inputs it was made
 * from. A run's candidates take the run's pinned inputs; a design-input candidate its `AssetInputRef`; a hand-added one
 * the draft's inputs at that moment. Picking a candidate puts the candidate and these inputs into the draft together.
 * Old candidates without the field read as `[]`.
 */
export interface CandidateInputs {
  inputs: InputRef[]
}

/**
 * Which 01 candidate PNGs are taken (3-4절). Now every candidate needs a fully transparent pixel; that stays for drawn
 * candidates of kinds placed on a transparent canvas. Candidates from a design input (`tool: 'asset'`) and those of
 * materials, tilesets and wall sets need only one pixel with alpha 128 or more, and are kept as they are: 02 splits
 * opaque at 128. A wall set is drawn on opaque #FA00FA as in game-workbench (01-wall.md); its 02 (`kinds_wall.normalize`)
 * takes the flat background out.
 */
export type CandidateAlphaRule = 'transparent-background' | 'some-opaque'

export function candidateAlphaRule(fit: PictureFit | TilePictureFit, tool: string): CandidateAlphaRule {
  if (tool === 'asset' || fit === 'tile' || fit === 'island' || fit === 'wall' || fit === 'box-wall') return 'some-opaque'
  return 'transparent-background'
}
