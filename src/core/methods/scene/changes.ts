import { SCENE_STAGES, type SceneDocument, type SceneEditField } from '../../../shared/scene'
import { applyValueChange, type ValueChange } from '../../edits'
import { asRecord, type JsonValue } from '../../json'
import type { MethodContext } from '../../method'
import { checkSceneDocument } from './checks'
import { parseSceneDocument } from './document'

const stageForField: Record<SceneEditField, string> = {
  model: SCENE_STAGES.model, materials: SCENE_STAGES.materials, lighting: SCENE_STAGES.camera,
  camera: SCENE_STAGES.camera, renderSettings: SCENE_STAGES.camera, takes: SCENE_STAGES.camera
}

function isSceneField(value: unknown): value is SceneEditField {
  return typeof value === 'string' && Object.hasOwn(stageForField, value)
}

export function sceneFieldChange<K extends SceneEditField>(doc: SceneDocument, field: K, after: SceneDocument[K]): ValueChange {
  return { type: 'value', path: [field], before: doc[field] as unknown as JsonValue, after: after as unknown as JsonValue }
}

export async function applySceneChange(doc: SceneDocument, raw: unknown, ctx: MethodContext, direction: 'forward' | 'backward') {
  const { type, path, before, after } = asRecord(raw, '3D 편집')
  const field: unknown = Array.isArray(path) && path.length === 1 ? path[0] : undefined
  if (type !== 'value' || !isSceneField(field) || before === undefined || after === undefined) {
    throw new Error('3D 편집은 장면 값과 바꾸기 전후 내용을 한 항목씩 기록해야 합니다.')
  }
  const stageId = ctx.stage?.id.replace(/\/ai\/[\w.-]+$/, '')
  if (doc.render || (stageId !== undefined && stageId !== stageForField[field])) {
    throw new Error(`이 단계에서는 장면의 ${field} 값을 고칠 수 없습니다.`)
  }
  const change: ValueChange = { type, path: [field], before: before as JsonValue, after: after as JsonValue }
  const next = parseSceneDocument(applyValueChange(doc, change, direction))
  if (doc.model.blob.hash !== next.model.blob.hash) throw new Error('새 GLB는 라이브러리에서 가져와 주세요.')
  const blocker = (await checkSceneDocument(next, ctx)).find(({ level }) => level === 'block')
  if (blocker) throw new Error(blocker.text)
  const recorded = direction === 'forward' ? sceneFieldChange(doc, field, next[field]) : change
  return { doc: next, recorded }
}
