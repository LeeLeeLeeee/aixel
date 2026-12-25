/**
 * M6a 약속: the kind registry the stage graph, 새 에셋, the library list and the export read instead of comparing
 * kinds. Characters keep their own code (`src/core/stages/character.ts`); the other kinds register an entry here.
 * M6a-core fills `graph`, `defaults` and `exportStage` (`KIND_STAGES`); M6a-tools adds `exportFiles`
 * (`src/core/kinds/export.ts`). Explained in docs/contracts/m6a-kinds.md.
 */

import type { TileKind } from '../../shared/tileKinds'
import type { TilePictureFit } from './tileFolder'
import type { AssetHandle, AssetKind } from '../asset'
import type { BlobRef } from '../blobs'
import type { MethodExport } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import type { GameProfile } from '../profile'
import type { AssetPaletteSnapshot } from '../../shared/palettes'
import type { EffectLayeredRequest, LayeredRequest } from '../../shared/layered/types'
import type { InputRef, VersionFile } from '../stage'
import type { PropCanvasChange } from '../../shared/propCanvas'
import { defaultsFor } from '../stages/character'
import {
  EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, KIND_STAGE_LABELS, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, PROP_STATES_STAGE,
  effectSettingsProblem, itemSettingsProblem, propCanvas, propSettingsProblem,
  type ItemSettings, type KindExportFields, type KindId, type KindSettings, type M6aKind, type PropState
} from '../../shared/kinds'
import { paintSettingsProblem } from '../../shared/paint'
import { PIXEL_CHARACTER_BASE, type CellPoint, type StageDef, type StageDefaults, type StageGraph, type StageId } from '../../shared/stages'

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
/** Fails to compile when `ASSET_KINDS` (core) and `KindId` (shared) drift apart. */
export const KIND_IDS_MATCH: Same<AssetKind, KindId> = true

/**
 * `assets/<assetId>/kind-request.json`: what the stages of an item, prop or effect read. Written at 새 에셋; a prop's
 * size (`settings.prop`, `defaults.canvas`) changes again with 「그림판 크기 바꾸기」 on its 손질 (W61c, `canvasChanges`).
 */
export interface KindRequestFile {
  schemaVersion: 1
  request: string
  settings: Extract<KindSettings, { kind: M6aKind }>
  /** Canvas, drawing height (`characterHeight`), palette and view for 02, from the settings and the profile. */
  defaults: StageDefaults
  /** How 02 fits the converted picture and what 02–04 check about its place (`input.json.fit`, 2-2절). */
  fit: PictureFit
  /** The profile as it was when the asset was made, or null (프로필 없음). */
  profile: GameProfile | null
  /** The profile's pictures of the same kind (its `items` for an item), copied into the asset's blobs. */
  references: { name: string; blob: BlobRef }[]
  /** M26: the palette the asset was made with, as it was then (a library version, or the profile's own colours); absent for none. */
  palette?: AssetPaletteSnapshot
  /**
   * M37: a layered prop (docs/contracts/m37-layers.md 3-1); M38: a layered effect (m38-effect-layers.md 3-1), told apart
   * by `settings.kind`. Absent on one-picture props and on other effects.
   */
  layered?: LayeredRequest | EffectLayeredRequest
  /** W61c: each 「그림판 크기 바꾸기」 of a prop, oldest first; absent before the first. */
  canvasChanges?: PropCanvasChange[]
  /** W160: the state pictures a one-picture prop has, in `PROP_STATES` order; absent for none (no 06 상태). */
  states?: PropState[]
  /** W214 「이 판으로 소품 만들기」: the confirmed item a prop was copied from, its 기준점 there, and how far the picture moved. */
  copiedFrom?: { source: InputRef; name: string; anchor: CellPoint; shift: CellPoint }
}

/** What one kind gives the app base. The base looks the entry up by `meta.kind`; nothing else compares kinds. */
export interface KindEntry {
  kind: M6aKind
  /** The 02 settings this kind starts from (2-2절: canvas, drawing height, how 02 fits the picture). Throws on settings out of range. `method`: the drawing method, when it has its own limits (2D 그림). */
  defaults(settings: KindSettings, profile: GameProfile | null, method?: string): StageDefaults & { fit: PictureFit }
  /** The stages, from the request file alone (so the graph never depends on a stage's state). */
  graph(asset: AssetHandle, request: KindRequestFile): StageGraph
  /**
   * The stage whose confirmed version is the asset's picture and is sent to the game (`StageGraph.exportStage`).
   * Items with poses send from 06 자세; its version names the 05 version it was made from.
   */
  exportStage(request: KindRequestFile): StageId
  /** The bundle files of the export stage's confirmed version: asset.json, the kind's PNG and JSON. */
  /** `itemAnimation`: the version of an item's or a prop's extra cuts that went in, marked as sent with the bundle. */
  exportFiles(asset: AssetHandle, version: VersionFile<PixelDocument>): Promise<MethodExport & {
    exportFields: KindExportFields; itemAnimation?: Pick<VersionFile<PixelDocument>, 'stageId' | 'version' | 'documentHash'>
  }>
}

/** The part of an entry M6a-core fills; `exportFiles` comes from M6a-tools. */
export type KindStages = Omit<KindEntry, 'exportFiles'>

/**
 * How 02 fits the converted picture into the canvas, and which place checks 02, 03 and 04 run (2-2절). Sent to
 * `python/stage.py` as `input.json.fit`; missing = `stand`.
 * - `stand`: characters, as now. Height to `characterHeight`, standing on the bottom, 1-cell transparent ring.
 * - `object`: items and effects. Shrunk by the long axis into the 1-cell ring, centred, small pictures never enlarged.
 *   Checked for not empty and the ring, not for height.
 * - `floor`: props. Shrunk by the long axis, never enlarged, centred across, the lowest opaque row on the bottom row.
 *   Checked for not empty, 1 transparent cell above and at the sides, and touching the bottom.
 */
export type PictureFit = 'stand' | 'object' | 'floor' | 'canvas'

/**
 * M4 그리기 of a motion's sheet (2-1절). M6a-tools takes the drawing part of
 * `src/core/stages/motionRuns.ts` out into a function that takes this.
 */
export interface DrawFramesInput {
  /** The confirmed picture drawn from. */
  source: InputRef
  /** One per cut: what the cut shows and its time. */
  rows: { pose: string; durationMs: number }[]
  /** The request check and the drawing both use it. */
  maxCuts: number
  request: { name: string; description: string; loop: boolean }
}

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE

export function base(kind: M6aKind | TileKind): StageDef[] {
  return [
    { id: DESIGN, label: '디자인', branch: 'base', runner: 'ai', inputs: [], candidates: true, editable: false, autoNext: null },
    { id: PIXEL, label: '픽셀', branch: 'base', runner: 'script', inputs: [DESIGN], candidates: false, editable: false, autoNext: kind === 'effect' ? null : CLEAN },
    ...kind === 'effect' ? [] : [
      { id: CLEAN, label: '정리', branch: 'base', runner: 'script', inputs: [PIXEL], candidates: false, editable: false, autoNext: null } satisfies StageDef,
      { id: TOUCH, label: '손질', branch: 'base', runner: 'human', inputs: [CLEAN], candidates: false, editable: true, autoNext: null } satisfies StageDef
    ]
  ]
}

function stage(id: StageId, runner: StageDef['runner'], input: StageId, editable: boolean, kindPanel: StageDef['kindPanel']): StageDef {
  return { id, label: KIND_STAGE_LABELS[id], branch: 'base', runner, inputs: [input], candidates: false, editable, autoNext: null, kindPanel }
}

function refuse(problem: string | null): void {
  if (problem) throw new Error(problem)
}

function settingsOf<K extends M6aKind>(settings: KindSettings, kind: K): Extract<KindSettings, { kind: K }> {
  if (settings.kind !== kind) throw new Error('종류와 설정이 맞지 않습니다')
  return settings as Extract<KindSettings, { kind: K }>
}

function itemSettings(request: KindRequestFile): ItemSettings {
  return settingsOf(request.settings, 'item').item
}

const propExportStage = (request: KindRequestFile): StageId => request.states ? PROP_STATES_STAGE : PROP_FINISH_STAGE
const itemExportStage = (request: KindRequestFile): StageId => itemSettings(request).madeFor ? ITEM_POSES_STAGE : ITEM_FINISH_STAGE

/**
 * The profile's palette and view; canvas and drawing height come from the kind. `personSize` keeps 02 from widening
 * the canvas: the kind's settings fix it, as a size the person typed does for a character.
 */
export function withCanvas<F extends PictureFit | TilePictureFit>(profile: GameProfile | null, canvas: { width: number; height: number }, characterHeight: number, fit: F): StageDefaults & { fit: F } {
  // W66: the profile's camera goes along, so a quarter-view game's item or effect is asked for in 쿼터뷰, not 탑다운.
  const { source, gameId, view, camera, palette, maxColors } = defaultsFor(profile)
  return { source, gameId, view, ...(camera === undefined ? {} : { camera }), canvas, characterHeight, palette, maxColors, personSize: true, fit }
}

export const KIND_STAGES: Readonly<Record<M6aKind, KindStages>> = {
  item: {
    kind: 'item',
    defaults(settings, profile) {
      const { item } = settingsOf(settings, 'item')
      refuse(itemSettingsProblem(item))
      return withCanvas(profile, { width: item.size, height: item.size }, item.size - 2, 'object')
    },
    graph(asset, request) {
      const item = itemSettings(request)
      const stages = [...base('item'), stage(ITEM_FINISH_STAGE, item.held ? 'ai' : 'script', TOUCH, false, 'item')]
      if (item.madeFor) stages.push(stage(ITEM_POSES_STAGE, 'ai', ITEM_FINISH_STAGE, true, 'poses'))
      return { kind: asset.meta.kind, method: asset.meta.method, stages, exportStage: itemExportStage(request) }
    },
    exportStage: itemExportStage
  },
  prop: {
    kind: 'prop',
    defaults(settings, profile) {
      const { prop } = settingsOf(settings, 'prop')
      refuse(propSettingsProblem(prop))
      const canvas = propCanvas(prop)
      return { ...withCanvas(profile, canvas, canvas.height - 1, 'floor'), view: prop.view === 'top-down' ? 'top' : 'side', camera: prop.view }
    },
    graph(asset, request) {
      // M37 (m37-layers.md 3-2): a layered prop edits its layers over the 04 base before 05 마무리.
      const finishFrom = request.layered ? PROP_LAYERS_STAGE : TOUCH
      const stages = [
        ...base('prop'),
        ...request.layered ? [stage(PROP_LAYERS_STAGE, 'human', TOUCH, true, 'layers')] : [],
        stage(PROP_FINISH_STAGE, 'script', finishFrom, false, 'prop'),
        ...request.states ? [stage(PROP_STATES_STAGE, 'ai', PROP_FINISH_STAGE, true, 'states')] : []
      ]
      return { kind: asset.meta.kind, method: asset.meta.method, stages, exportStage: propExportStage(request) }
    },
    exportStage: propExportStage
  },
  effect: {
    kind: 'effect',
    defaults(settings, profile, method) {
      const { effect } = settingsOf(settings, 'effect')
      refuse(method === 'paint' ? paintSettingsProblem('effect', settings) : effectSettingsProblem(effect))
      return withCanvas(profile, { width: effect.frameWidth, height: effect.frameHeight }, effect.frameHeight - 2, 'object')
    },
    graph(asset, request) {
      // M38 (m38-effect-layers.md 3-2): a layered effect is one 레이어 편집 stage, made at 새 에셋 and sent from.
      if (request.layered) {
        const layers: StageDef = { ...stage(PROP_LAYERS_STAGE, 'human', PROP_LAYERS_STAGE, true, 'layers'), inputs: [] }
        return { kind: asset.meta.kind, method: asset.meta.method, stages: [layers], exportStage: PROP_LAYERS_STAGE }
      }
      const stages = [
        ...base('effect'),
        stage(EFFECT_FRAMES_STAGE, 'ai', PIXEL, true, 'effect-frames'),
        stage(EFFECT_FINISH_STAGE, 'script', EFFECT_FRAMES_STAGE, false, 'effect')
      ]
      return { kind: asset.meta.kind, method: asset.meta.method, stages, exportStage: EFFECT_FINISH_STAGE }
    },
    exportStage(request) {
      return request.layered ? PROP_LAYERS_STAGE : EFFECT_FINISH_STAGE
    }
  }
}

export function isM6aKind(kind: string): kind is M6aKind {
  return kind === 'item' || kind === 'prop' || kind === 'effect'
}
