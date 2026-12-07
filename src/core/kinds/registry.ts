/**
 * M6a 약속: the kind registry the stage graph, 새 에셋, the library list and the export read instead of comparing
 * kinds. Characters keep their own code (`src/core/stages/character.ts`); the other kinds register an entry here.
 * Types only; `src/core/stages/kinds.ts` (M6a-core) and `src/core/kinds/export.ts` (M6a-tools) fill them.
 * Explained in docs/contracts/m6a-kinds.md.
 */

import type { AssetHandle, AssetKind } from '../asset'
import type { BlobRef } from '../blobs'
import type { MethodExport } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import type { GameProfile } from '../profile'
import type { VersionFile } from '../stage'
import type { KindExportFields, KindId, KindSettings, M6aKind } from '../../shared/kinds'
import type { StageDefaults, StageGraph, StageId } from '../../shared/stages'

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
/** Fails to compile when `ASSET_KINDS` (core) and `KindId` (shared) drift apart. */
export const KIND_IDS_MATCH: Same<AssetKind, KindId> = true

/** `assets/<assetId>/kind-request.json`: what the stages of an item, prop or effect read. Written once, at 새 에셋. */
export interface KindRequestFile {
  schemaVersion: 1
  request: string
  settings: KindSettings
  /** Canvas, drawing height (`characterHeight`), palette and view for 02, from the settings and the profile. */
  defaults: StageDefaults
  /** The profile as it was when the asset was made, or null (프로필 없음). */
  profile: GameProfile | null
  /** The profile's pictures of the same kind (its `items` for an item), copied into the asset's blobs. */
  references: { name: string; blob: BlobRef }[]
}

/** What one kind gives the app base. The base looks the entry up by `meta.kind`; nothing else compares kinds. */
export interface KindEntry {
  kind: M6aKind
  /** The 02 settings this kind starts from (2절 표: canvas, drawing height, where 02 places the picture). */
  defaults(settings: KindSettings, profile: GameProfile | null): StageDefaults & { place: PicturePlace }
  /** The stages, from the request file alone (so the graph never depends on a stage's state). */
  graph(asset: AssetHandle, request: KindRequestFile): StageGraph
  /**
   * The stage whose confirmed version is the asset's picture and is sent to the game (`StageGraph.exportStage`).
   * Items with poses send from 06 자세; its version names the 05 version it was made from.
   */
  exportStage(request: KindRequestFile): StageId
  /** The bundle files of the export stage's confirmed version: asset.json, the kind's PNG and JSON. */
  exportFiles(asset: AssetHandle, version: VersionFile<PixelDocument>): Promise<MethodExport & { exportFields: KindExportFields }>
}

/**
 * Where 02 puts the converted picture in the canvas. Characters and props stand on the bottom row; items and effects
 * sit in the middle. Sent to `python/stage.py` as `input.json.place` (missing = `bottom`, as now).
 */
export type PicturePlace = 'bottom' | 'center'
