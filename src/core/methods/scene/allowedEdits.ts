import { z } from 'zod'
import { SCENE_DIRECTIONS, SCENE_STAGES, type SceneDocument } from '../../../shared/scene'
import { canonicalJson } from '../../hash'

const materialFields = ['color', 'roughness', 'metalness'] as const
const lightFields = ['azimuthDeg', 'elevationDeg', 'color', 'intensity'] as const
const cameraFields = ['projection', 'target', 'baseDirection'] as const
const angleFields = ['azimuthDeg', 'elevationDeg'] as const
const direction = z.enum(['single', ...SCENE_DIRECTIONS['top-down']])

export const sceneAiPath = z.union([
  z.tuple([z.literal('materials'), z.number().int().min(0).max(8191), z.enum(materialFields)]),
  z.tuple([z.literal('lighting'), z.literal('ambientIntensity')]),
  z.tuple([z.literal('lighting'), z.literal('key'), z.enum(lightFields)]),
  z.tuple([z.literal('camera'), z.enum(cameraFields)]),
  z.tuple([z.literal('camera'), z.literal('directions'), direction, z.enum(angleFields)]),
  z.tuple([z.literal('takes'), z.string().min(1).max(128)])
])

type SceneAiPath = z.infer<typeof sceneAiPath>

export function assertSceneAiPaths(paths: unknown, stageId: string): SceneAiPath[] {
  const parsed = z.array(sceneAiPath).safeParse(paths)
  if (!parsed.success || parsed.data.some(([field]) =>
    stageId === SCENE_STAGES.materials ? field !== 'materials' : stageId !== SCENE_STAGES.camera || field === 'materials'
  )) throw new Error('이 단계에서 AI가 고칠 수 있는 장면 값만 골라 주세요.')
  return parsed.data
}

export function assertSceneAiChange(before: SceneDocument, after: SceneDocument, stageId: string, scope?: SceneAiPath[]): void {
  const { camera: beforeCamera, materials: beforeMaterials, lighting: beforeLight, takes: beforeTakes, ...beforeFixed } = before
  const { camera: afterCamera, materials: afterMaterials, lighting: afterLight, takes: afterTakes, ...afterFixed } = after
  const beforeDirections = beforeCamera.directions
  const afterDirections = afterCamera.directions
  const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right)
  if (!same(beforeFixed, afterFixed) || beforeCamera.view !== afterCamera.view ||
      !same(beforeDirections.map(({ id }) => id), afterDirections.map(({ id }) => id)) ||
      !same(beforeTakes.map(({ id }) => id), afterTakes.map(({ id }) => id))) {
    throw new Error('AI는 장면 설정, 카메라 시점, 방향 목록이나 계획 목록을 바꿀 수 없습니다.')
  }

  const changed: SceneAiPath[] = []
  const record = (path: SceneAiPath, left: unknown, right: unknown) => {
    if (!same(left, right)) changed.push(path)
  }
  const beforeByIndex = new Map(beforeMaterials.map((entry) => [entry.materialIndex, entry]))
  const afterByIndex = new Map(afterMaterials.map((entry) => [entry.materialIndex, entry]))
  for (const index of new Set([...beforeByIndex.keys(), ...afterByIndex.keys()])) {
    const left = beforeByIndex.get(index)
    const right = afterByIndex.get(index)
    if (!left && right && materialFields.every((field) => right[field] === undefined)) {
      throw new Error('AI는 값이 없는 재질 덮어쓰기를 추가할 수 없습니다.')
    }
    for (const field of materialFields) record(['materials', index, field], left?.[field], right?.[field])
  }
  record(['lighting', 'ambientIntensity'], beforeLight.ambientIntensity, afterLight.ambientIntensity)
  for (const field of lightFields) record(['lighting', 'key', field], beforeLight.key[field], afterLight.key[field])
  for (const field of cameraFields) record(['camera', field], beforeCamera[field], afterCamera[field])
  beforeDirections.forEach((row, i) => {
    for (const field of angleFields) record(['camera', 'directions', row.id, field], row[field], afterDirections[i][field])
  })
  beforeTakes.forEach((row, i) => record(['takes', row.id], row, afterTakes[i]))
  assertSceneAiPaths(changed, stageId)
  if (scope) {
    const keys = new Set(scope.map((path) => JSON.stringify(path)))
    if (changed.some((path) => !keys.has(JSON.stringify(path)))) throw new Error('실행에서 고른 범위 밖의 장면 값은 바꿀 수 없습니다.')
  }
}
