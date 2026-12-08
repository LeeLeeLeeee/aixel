import { SCENE_STAGES, type SceneDocument } from '../../../shared/scene'
import { hashJson } from '../../hash'
import { defaultStill } from './import'

export function copySceneInput(upstream: { stageId: string; document: SceneDocument }, own: SceneDocument) {
  const { model } = upstream.document
  const materials = (upstream.stageId === SCENE_STAGES.materials ? upstream.document.materials : own.materials)
    .filter((item) => item.modelHash === model.blob.hash)
  const takes = own.takes.filter(({ clip }) => !clip || clip.modelHash === model.blob.hash)
  const removedMaterials = own.materials.filter((item) => item.modelHash !== model.blob.hash).map(({ materialIndex }) => materialIndex)
  const removedTakes = own.takes.filter(({ clip }) => clip && clip.modelHash !== model.blob.hash).map(({ id }) => id)
  const warnings: string[] = []
  if (removedMaterials.length) warnings.push(`새 GLB에 맞지 않는 재질 덮어쓰기를 뺐습니다. 재질 번호 ${removedMaterials.join(', ')}`)
  if (removedTakes.length) warnings.push(`새 GLB에 맞지 않는 클립 계획을 뺐습니다. ${removedTakes.map((id) => `「${id}」`).join(', ')}`)
  return { document: { ...own, model, materials, takes: takes.length ? takes : [defaultStill()] }, warnings }
}

export function sceneOutputChange(previous: SceneDocument, next: SceneDocument) {
  const before = previous.render
  const after = next.render
  if (!before || !after || before.settingsHash !== after.settingsHash || before.takeId !== after.takeId ||
      hashJson(before.input) !== hashJson(after.input)) return
  const pictures = (render: NonNullable<SceneDocument['render']>) =>
    render.pictureSet.directions.map(({ id, frames }) => [id, frames.map(({ blob }) => blob.hash)])
  if (hashJson(pictures(before)) !== hashJson(pictures(after))) return 'same-settings-rerender' as const
}
