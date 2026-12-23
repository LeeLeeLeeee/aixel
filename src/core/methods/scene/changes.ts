import { SCENE_STAGES, type SceneDocument, type SceneEditField } from '../../../shared/scene'
import { applyValueChange, type ValueChange } from '../../edits'
import { canonicalJson } from '../../hash'
import { asRecord, type JsonValue } from '../../../shared/json'
import type { MethodContext } from '../../method'
import { assertSceneAiChange } from './allowedEdits'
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

type ModelValues = Pick<SceneDocument, 'model' | 'materials' | 'takes'>

function modelValues({ model, materials, takes }: ModelValues): ModelValues {
  return { model, materials, takes }
}

export function sceneModelChange(doc: SceneDocument, after: ModelValues) {
  return { type: 'scene-model-replace', before: modelValues(doc), after } as const
}

async function checkedScene(value: unknown, ctx: MethodContext): Promise<SceneDocument> {
  const next = parseSceneDocument(value)
  const blocker = (await checkSceneDocument(next, ctx)).find(({ level }) => level === 'block')
  if (blocker) throw new Error(blocker.text)
  return next
}

async function applyModelChange(doc: SceneDocument, from: unknown, to: unknown, ctx: MethodContext) {
  if (doc.render || ctx.stage?.id !== SCENE_STAGES.model) throw new Error('GLB는 모델에서 바꿀 수 있습니다.')
  if (canonicalJson(modelValues(doc)) !== canonicalJson(from)) throw new Error('지금 모델이 편집 기록과 다릅니다.')
  const { model, materials, takes } = asRecord(to, '바꾼 모델')
  return checkedScene({ ...doc, model, materials, takes }, ctx)
}

export async function applySceneChange(doc: SceneDocument, raw: unknown, ctx: MethodContext, direction: 'forward' | 'backward') {
  const { type, path, before, after } = asRecord(raw, '3D 편집')
  if (type === 'scene-model-replace') {
    const forward = direction === 'forward'
    const next = await applyModelChange(doc, forward ? before : after, forward ? after : before, ctx)
    return { doc: next, recorded: forward ? sceneModelChange(doc, modelValues(next)) : sceneModelChange(next, modelValues(doc)) }
  }
  const field: unknown = Array.isArray(path) && path.length === 1 ? path[0] : undefined
  if (type !== 'value' || !isSceneField(field) || before === undefined || after === undefined) {
    throw new Error('3D 편집은 장면 값과 바꾸기 전후 내용을 한 항목씩 기록해야 합니다.')
  }
  const rawStageId = ctx.stage?.id
  const stageId = rawStageId?.replace(/\/ai\/[\w.-]+$/, '')
  if (doc.render || stageId !== stageForField[field]) {
    throw new Error(`이 단계에서는 장면의 ${field} 값을 고칠 수 없습니다.`)
  }
  const change: ValueChange = { type, path: [field], before: before as JsonValue, after: after as JsonValue }
  const value = applyValueChange(doc, change, direction)
  if (doc.model.blob.hash !== value.model?.blob?.hash) throw new Error('새 GLB는 모델에서 파일을 골라 주세요.')
  const next = await checkedScene(value, ctx)
  if (stageId !== rawStageId) assertSceneAiChange(doc, next, stageId)
  const recorded = direction === 'forward' ? sceneFieldChange(doc, field, next[field]) : change
  return { doc: next, recorded }
}
