import type { EditorTarget } from './editor'
import { SCENE_STAGES, type SceneCheck, type SceneDocument, type SceneEditField } from './scene'

/** Stages whose draft the 3D editor changes. 04 and 05 are made by the render script and only viewed. */
export const SCENE_EDITOR_STAGES: readonly string[] = [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera]

/** Fields each editable stage may change (the core refuses the others). */
export const SCENE_STAGE_FIELDS: Readonly<Record<string, readonly SceneEditField[]>> = {
  [SCENE_STAGES.model]: ['model'],
  [SCENE_STAGES.materials]: ['materials'],
  [SCENE_STAGES.camera]: ['lighting', 'camera', 'renderSettings', 'takes']
}

/** Why a 3D asset has no 「게임에 보내기」: shown beside the disabled button and in the library row. */
export const SCENE_SEND_WHY = '3D 렌더는 픽셀이나 2D 에셋의 디자인 입력으로 고른 뒤 그 에셋에서 게임에 보냅니다.'

/** 01 keeps a place for a model generator; none is chosen in M9. */
export const SCENE_GENERATOR_WHY = 'GLB 파일을 가져와 주세요.'

export interface SceneModelSummary {
  scenes: { name: string; triangles: number }[]
  materials: { name: string; unlit: boolean }[]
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
}

export interface ScenePreviewState {
  settingsHash: string
  /** `readScenePreview` found a stored PNG for this hash. */
  stored: boolean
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
  preview(target: EditorTarget, hash: string): Promise<{ ok: true; hash: string } | { ok: false; error: string }>
}

export const SCENE_IPC = {
  open: 'scene-editor:open',
  model: 'scene-editor:model',
  act: 'scene-editor:act',
  chooseGlb: 'scene-editor:choose-glb',
  replaceModel: 'scene-editor:replace-model',
  importGlb: 'scene-editor:import-glb',
  previewState: 'scene-editor:preview-state',
  preview: 'sceneRender:preview'
} as const
