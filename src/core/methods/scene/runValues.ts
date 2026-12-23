import { z } from 'zod'
import { SCENE_STAGES, type SceneDocument, type SceneEditField } from '../../../shared/scene'
import type { SceneRunPath, SceneRunValue } from '../../../shared/sceneRuns'
import { canonicalJson } from '../../hash'
import type { JsonValue } from '../../../shared/json'
import { sceneFieldChange } from './changes'
import { parseSceneDocument } from './document'
import { cutKey, directionId } from './renderRequest'

const identifier = z.string().min(1).max(128)
export const scenePath = z.union([
  z.tuple([z.literal('materials'), z.number().int().min(0).max(8191), z.enum(['color', 'roughness', 'metalness'])]),
  z.tuple([z.literal('lighting'), z.literal('ambientIntensity')]),
  z.tuple([z.literal('lighting'), z.literal('key'), z.enum(['azimuthDeg', 'elevationDeg', 'color', 'intensity'])]),
  z.tuple([z.literal('camera'), z.enum(['projection', 'target', 'baseDirection'])]),
  z.tuple([z.literal('camera'), z.literal('directions'), directionId, z.enum(['azimuthDeg', 'elevationDeg'])]),
  z.tuple([z.literal('takes'), identifier])
])

export const sceneScope = z.object({
  kind: z.literal('scene-edit'), reason: z.string().trim().min(1).max(4096), takeId: identifier, cut: cutKey,
  paths: z.array(scenePath).min(1).max(128).refine((paths) => new Set(paths.map(pathKey)).size === paths.length, '같은 장면 값을 두 번 골랐습니다.')
}).strict()
export type SceneScope = z.infer<typeof sceneScope>

export function pathKey(path: SceneRunPath): string {
  return JSON.stringify(path)
}

export const sameSceneValue = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b)

export function assertScenePaths(paths: SceneRunPath[], stageId: string): void {
  const permitted = stageId === SCENE_STAGES.materials ? ['materials']
    : stageId === SCENE_STAGES.camera ? ['lighting', 'camera', 'takes'] : []
  if (paths.some(([field]) => !permitted.includes(field))) throw new Error('이 단계에서 고칠 수 있는 장면 값만 골라 주세요.')
}

export function sceneValue(doc: SceneDocument, path: SceneRunPath): JsonValue {
  let value: unknown
  switch (path[0]) {
    case 'materials': value = doc.materials.find((entry) => entry.materialIndex === path[1])?.[path[2]] ?? null; break
    case 'lighting': value = path[1] === 'key' ? doc.lighting.key[path[2]] : doc.lighting.ambientIntensity; break
    case 'camera': value = path[1] === 'directions' ? doc.camera.directions.find(({ id }) => id === path[2])?.[path[3]] : doc.camera[path[1]]; break
    case 'takes': value = doc.takes.find(({ id }) => id === path[1]); break
  }
  if (value === undefined) throw new Error(`장면에서 ${path.join(' / ')} 값을 찾을 수 없습니다.`)
  return value as JsonValue
}

export interface SceneValueWrite { path: SceneRunPath; after: JsonValue }

export function applySceneValues(doc: SceneDocument, writes: SceneValueWrite[]): SceneDocument {
  const next = structuredClone(doc)
  for (const { path, after } of writes) {
    sceneValue(next, path)
    switch (path[0]) {
      case 'materials': {
        let entry = next.materials.find(({ materialIndex }) => materialIndex === path[1])
        if (!entry) {
          if (after === null) break
          entry = { modelHash: doc.model.blob.hash, materialIndex: path[1] }
          next.materials.push(entry)
        }
        if (after === null && entry[path[2]] !== undefined) {
          delete entry[path[2]]
          if (entry.color === undefined && entry.roughness === undefined && entry.metalness === undefined) {
            next.materials.splice(next.materials.indexOf(entry), 1)
          }
        } else if (after !== null) Object.assign(entry, { [path[2]]: after })
        break
      }
      case 'lighting': {
        if (path[1] === 'key') Object.assign(next.lighting.key, { [path[2]]: after })
        else Object.assign(next.lighting, { ambientIntensity: after })
        break
      }
      case 'camera': {
        if (path[1] === 'directions') Object.assign(next.camera.directions.find(({ id }) => id === path[2])!, { [path[3]]: after })
        else Object.assign(next.camera, { [path[1]]: after })
        break
      }
      case 'takes': {
        if (!after || typeof after !== 'object' || Array.isArray(after) || after.id !== path[1]) throw new Error('편집할 렌더 계획의 ID를 그대로 두어 주세요.')
        Object.assign(next.takes, { [next.takes.findIndex(({ id }) => id === path[1])]: after })
        break
      }
    }
  }
  return parseSceneDocument(next)
}

export function sceneValueChanges(before: SceneDocument, after: SceneDocument) {
  const fields: SceneEditField[] = ['materials', 'lighting', 'camera', 'takes']
  return fields.filter((field) => !sameSceneValue(before[field], after[field]))
    .map((field) => sceneFieldChange(before, field, after[field]))
}

export function sceneRunValues(base: SceneDocument, ai: SceneDocument, mine: SceneDocument, scope: SceneScope): SceneRunValue[] {
  const values = scope.paths.flatMap((path) => {
    const before = sceneValue(base, path)
    const aiValue = sceneValue(ai, path)
    if (sameSceneValue(before, aiValue)) return []
    const current = sceneValue(mine, path)
    return [{ path, before, ai: aiValue, mine: current, conflict: !sameSceneValue(before, current) && !sameSceneValue(aiValue, current) }]
  })
  // Independent override order is incidental. All unscoped values, including the model, must still match.
  const order = (doc: SceneDocument) => ({ ...doc, materials: [...doc.materials].sort((a, b) => a.materialIndex - b.materialIndex) })
  const reconstructed = applySceneValues(base, values.map(({ path, ai: after }) => ({ path, after })))
  if (!sameSceneValue(order(reconstructed), order(ai))) throw new Error('AI 작업본이 허용한 장면 값 밖을 바꿨습니다.')
  return values
}
