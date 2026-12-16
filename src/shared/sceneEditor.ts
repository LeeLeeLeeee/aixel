import type { PictureSet } from './assetInputs'
import type { EditorTarget } from './editor'
import type { ScenePreviewReply } from './sceneRuns'
import { SCENE_STAGES, type SceneCheck, type SceneCutKey, type SceneDirectionId, type SceneDocument, type SceneEditField, type SceneTake, type SceneView } from './scene'

/** Stages whose draft the 3D editor changes. 04 and 05 are made by the render script and only viewed. */
export const SCENE_EDITOR_STAGES: readonly string[] = [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera]

/** Fields each editable stage may change (the core refuses the others). */
export const SCENE_STAGE_FIELDS: Readonly<Record<string, readonly SceneEditField[]>> = {
  [SCENE_STAGES.model]: ['model'],
  [SCENE_STAGES.materials]: ['materials'],
  [SCENE_STAGES.camera]: ['lighting', 'camera', 'renderSettings', 'takes']
}

/** Why a 3D asset has no 「게임에 보내기」: shown beside the disabled button and in the library row. */
export const SCENE_SEND_WHY = '3D 렌더는 픽셀이나 2D 에셋을 만들 때 시작할 그림으로 고른 뒤 그 에셋에서 게임에 보냅니다.'

/** 01 keeps a place for a model generator; none is chosen in M9. U6: the state in words, not a request (the GLB's file name is not kept). */
export const SCENE_GENERATOR_WHY = '가져온 GLB 모형을 쓰는 중 · 바꾸려면 「GLB 바꾸기」로 다시 가져옵니다. 모델 생성기는 쓰지 않습니다.'
/** The same place when the stored GLB cannot be read. */
export const SCENE_GENERATOR_BROKEN = 'GLB 모형을 읽지 못했습니다 · 「GLB 바꾸기」로 다시 가져옵니다.'

export interface SceneModelSummary {
  scenes: { name: string; triangles: number }[]
  /** The GLB's original material factors, with base colour in linear RGBA. */
  materials: { name: string; unlit: boolean; baseColor: [number, number, number, number]; roughness: number; metalness: number }[]
  clips: { name: string; durationMs: number }[]
}

export interface SceneEditorView {
  name: string
  document: SceneDocument
  hash: string
  version: number | null
  undoId: string | null
  redoId: string | null
  lastEdit: { reason: string; author: string } | null
  checks: SceneCheck[]
  /** What the GLB holds, or null with `modelProblem` when it cannot be read. */
  model: SceneModelSummary | null
  modelProblem: string | null
  /** Key of the stored off-screen preview (`sceneSettingsHash`). */
  settingsHash: string
}

export type SceneEditorEdit = { [K in SceneEditField]: { type: 'edit'; hash: string; reason: string; field: K; after: SceneDocument[K] } }[SceneEditField]

export type SceneEditorAction = SceneEditorEdit | { type: 'undo' | 'redo'; hash: string; id: string }

export interface SceneImportInput {
  root: string
  file: string
  name: string
  profileId: string | null
  /** Without a profile: the view to open with (default top-down). A profile's own view wins. */
  view?: SceneView | null
  /** Top-down and quarter: all 8 directions instead of the first 4. */
  eightDirections?: boolean
  /** The base direction, one of the opened set (default its first). */
  baseDirection?: SceneDirectionId | null
}

export interface ScenePreviewState {
  settingsHash: string
  /** `readScenePreview` found a stored PNG for this hash. */
  stored: boolean
}

/** One 04/05 render set as the stage screen plays it: every cut's PNG and the checks that name a cut. */
export interface SceneSetView {
  takeId: string
  canvas: { width: number; height: number }
  anchor: PictureSet['anchor']
  baseDirection: SceneDirectionId
  loop: boolean
  /** `png` is null when the cut's PNG could not be read; `problem` says why. */
  directions: { id: SceneDirectionId; frames: { png: string | null; problem: string | null; durationMs: number; takenAtMs: number | null }[] }[]
  /** Check id → the cut it is about (the stage screen's check rows carry the same ids). */
  cutChecks: Record<string, SceneCutKey>
}

/** A confirmed 03 version a 04/05 render can start from, with the plans it holds. */
export interface SceneRenderInput {
  version: number
  hash: string
  takes: SceneTake[]
  clips: { name: string }[]
}

type Reply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelSceneApi {
  open(target: EditorTarget): Promise<Reply<SceneEditorView>>
  /** The draft's GLB bytes, for the live view. `hash` is the draft hash the editor read. */
  model(target: EditorTarget, hash: string): Promise<Reply<Uint8Array<ArrayBuffer>>>
  act(target: EditorTarget, action: SceneEditorAction): Promise<Reply<SceneEditorView>>
  chooseGlb(): Promise<string | null>
  /** 01 only, people only: one edit that swaps the GLB and drops the material and clip plans tied to the old one. */
  replaceModel(target: EditorTarget, file: string, hash: string): Promise<Reply<{ view: SceneEditorView; removedMaterials: number[]; removedTakes: string[] }>>
  importGlb(input: SceneImportInput): Promise<Reply<{ assetId: string }>>
  /** The stage's draft (or latest version when it has no draft): its scene settings hash and whether its preview is stored. Null when it has neither. */
  previewState(target: EditorTarget): Promise<Reply<ScenePreviewState | null>>
  /** Draws the stage's base-direction preview with the off-screen renderer (M9-tools' `sceneRender:preview`). `hash` is the scene settings hash. */
  preview(target: EditorTarget, hash: string): Promise<ScenePreviewReply>
  /** 04/05: the render set of a version, or of the draft when `version` is null. Null when it holds no render yet. */
  renderSet(target: EditorTarget, version: number | null): Promise<Reply<SceneSetView | null>>
  /** 04/05: the confirmed 03 versions to render from. */
  renderInputs(target: EditorTarget): Promise<Reply<SceneRenderInput[]>>
}

export const SCENE_IPC = {
  open: 'scene-editor:open',
  model: 'scene-editor:model',
  act: 'scene-editor:act',
  chooseGlb: 'scene-editor:choose-glb',
  replaceModel: 'scene-editor:replace-model',
  importGlb: 'scene-editor:import-glb',
  previewState: 'scene-editor:preview-state',
  preview: 'sceneRender:preview',
  renderSet: 'scene-editor:render-set',
  renderInputs: 'scene-editor:render-inputs'
} as const
