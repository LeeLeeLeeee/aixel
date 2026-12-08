import type { PictureSet, PictureSetDirection } from './assetInputs'
import type { InputVersionRef } from './stages'

export const SCENE_METHOD = '3d'
export const SCENE_STAGES = {
  model: '01-model',
  materials: '02-materials',
  camera: '03-camera',
  render: '04-render',
  motion: '05-motion'
} as const
export type SceneStageId = (typeof SCENE_STAGES)[keyof typeof SCENE_STAGES]
export type SceneView = NonNullable<PictureSet['view']>
export type SceneDirectionId = PictureSetDirection
export const SCENE_DIRECTIONS = {
  'top-down': ['e', 's', 'n', 'w', 'se', 'ne', 'sw', 'nw'],
  quarter: ['se', 'ne', 'sw', 'nw', 'e', 's', 'n', 'w'],
  side: ['single']
} as const satisfies Record<SceneView, readonly SceneDirectionId[]>
/** Default camera azimuth per direction id: GLB front (+Z) is 0° and `s`; neighbours of the 8 directions are 45° apart. */
export const SCENE_DIRECTION_AZIMUTH: Readonly<Record<SceneDirectionId, number>> = {
  s: 0, sw: 45, w: 90, nw: 135, n: 180, ne: 225, e: 270, se: 315, single: 0
}

export interface ScenePoint { x: number; y: number }
export interface SceneVec3 extends ScenePoint { z: number }

export interface SceneModel {
  blob: { hash: string; ext: 'glb' }
  sceneIndex: number
  scale: number
  /** Fixed XYZ Euler rotation in degrees. */
  rotation: SceneVec3
  /** Ground point in the corrected scene's coordinates. */
  ground: SceneVec3
}

export interface SceneMaterial {
  modelHash: string
  materialIndex: number
  /** Linear RGBA factors, following glTF. */
  color?: [number, number, number, number]
  roughness?: number
  metalness?: number
}

export interface SceneLighting {
  key: { azimuthDeg: number; elevationDeg: number; color: string; intensity: number }
  ambientIntensity: number
}

export interface SceneDirection {
  id: SceneDirectionId
  azimuthDeg: number
  elevationDeg: number
}

export interface SceneCamera {
  view: SceneView
  baseDirection: SceneDirectionId
  directions: SceneDirection[]
  target: SceneVec3
  projection: { kind: 'orthographic'; span: number } | { kind: 'perspective'; fovDeg: number; distance: number }
}

export interface SceneRenderSettings {
  canvas: PictureSet['canvas']
  margin: { top: number; right: number; bottom: number; left: number }
  anchor: ScenePoint
  outline: boolean
  toon: boolean
}

export interface SceneClipRef { modelHash: string; clipIndex: number }
export interface SceneFrame { takenAtMs: number | null; durationMs: number }
export type SceneTake =
  | { id: string; kind: 'still'; clip: SceneClipRef | null; frames: [SceneFrame]; loop: false }
  | { id: string; kind: 'motion'; clip: SceneClipRef; frames: SceneFrame[]; loop: boolean }

export interface SceneCutKey { direction: SceneDirectionId; frame: number }
export interface SceneProjection {
  /** Pixel-edge coordinates in the output canvas, with exclusive right and bottom. */
  bounds: { left: number; top: number; right: number; bottom: number }
  anchor: ScenePoint
  depthClipped: boolean
}
export interface SceneCutFacts extends SceneCutKey { projection: SceneProjection }
export interface SceneRendererId { name: string; version: string }
export interface SceneRenderContext { webglRenderer: string; pixelRatio: 1; antialiasSamples: number }
export type SceneRenderInputRef = InputVersionRef & { stageId: typeof SCENE_STAGES.camera }

export interface SceneRender {
  takeId: string
  input: SceneRenderInputRef
  settingsHash: string
  renderer: SceneRendererId
  context: SceneRenderContext
  pictureSet: PictureSet
  pictureSetHash: string
  cuts: SceneCutFacts[]
}

export interface SceneDocument {
  schemaVersion: 1
  model: SceneModel
  materials: SceneMaterial[]
  lighting: SceneLighting
  camera: SceneCamera
  renderSettings: SceneRenderSettings
  takes: SceneTake[]
  render: SceneRender | null
}

export type SceneEditField = 'model' | 'materials' | 'lighting' | 'camera' | 'renderSettings' | 'takes'

export type SceneRenderTask = { takeId: string; input: SceneRenderInputRef; reason?: string } & (
  | { scope: 'all' }
  | { scope: 'cuts'; cuts: SceneCutKey[]; draftHash: string }
)

export interface SceneRenderRequest {
  schemaVersion: 1
  take: SceneTake
  /** Scene direction order, including directions omitted from a partial render. */
  directions: SceneDirectionId[]
  cuts: (SceneCutKey & SceneFrame & { path: string })[]
}

export interface SceneRenderResult {
  schemaVersion: 1
  renderer: SceneRendererId
  context: SceneRenderContext
  cuts: (SceneCutFacts & { path: string; hash: string })[]
}

export interface SceneCheck {
  id: string
  level: 'block' | 'warn'
  text: string
  cut?: SceneCutKey
  marks: { x: number; y: number; width: number; height: number; label?: string }[]
}
