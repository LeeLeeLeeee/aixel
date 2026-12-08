import type { SceneCheck, SceneCutKey, SceneDirectionId } from './scene'

/** Paths are merge units. Projection and the take's clip/frames/loop are each one value. */
export type SceneRunPath =
  | ['materials', number, 'color' | 'roughness' | 'metalness']
  | ['lighting', 'ambientIntensity']
  | ['lighting', 'key', 'azimuthDeg' | 'elevationDeg' | 'color' | 'intensity']
  | ['camera', 'projection' | 'target' | 'baseDirection']
  | ['camera', 'directions', SceneDirectionId, 'azimuthDeg' | 'elevationDeg']
  | ['takes', string]

export interface SceneAiTask {
  kind: 'scene-edit'
  reason: string
  paths: SceneRunPath[]
  takeId: string
  cut: SceneCutKey
}

export interface SceneRunValue {
  path: SceneRunPath
  before: unknown
  ai: unknown
  mine: unknown
  conflict: boolean
}

export interface SceneRunDetail {
  kind: 'scene-edit'
  cut: SceneCutKey
  takeId: string
  values: SceneRunValue[]
  checks: SceneCheck[]
  blockedWhy: string | null
  minePreview: string | null
}

export interface SceneRunAccept {
  picks: { path: SceneRunPath; keep: 'ai' | 'mine' }[]
}
