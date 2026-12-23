import { SCENE_METHOD, SCENE_STAGES, type SceneDocument } from '../../../shared/scene'
import type { StageDef } from '../../../shared/stages'
import { hashJson } from '../../hash'
import type { DrawingMethod } from '../../method'
import { StageStore } from '../../stage'
import { asRecord } from '../../../shared/json'
import { assertSceneAiChange, assertSceneAiPaths } from './allowedEdits'
import { applySceneChange } from './changes'
import { checkSceneDocument, checkSceneRenderProvenance } from './checks'
import { parseSceneDocument, sceneSettingsHash } from './document'
import { copySceneInput, sceneOutputChange } from './upstream'
import { readScenePreview } from './preview'

const { model, materials, camera, render, motion } = SCENE_STAGES
const stages: StageDef[] = [
  { id: model, label: '모델', runner: 'human', inputs: [], candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: materials, label: '재질', runner: 'human', redoRunner: 'ai', inputs: [model], copyInput: true, candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: camera, label: '조명과 카메라', runner: 'human', redoRunner: 'ai', inputs: [materials], copyInput: true, candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: render, label: '렌더', runner: 'script', inputs: [camera], candidates: false, editable: false, branch: 'base', autoNext: null },
  { id: motion, label: '동작', runner: 'script', inputs: [camera], candidates: false, editable: false, branch: 'base', autoNext: null }
]

export const sceneMethod: DrawingMethod<SceneDocument> = {
  id: SCENE_METHOD,
  label: '3D',
  exportStage: render,
  graph: (asset) => ({ kind: asset.meta.kind, method: SCENE_METHOD, exportStage: render, stages }),
  parseDocument: parseSceneDocument,
  versionDocument: (doc) => doc,
  typedEdits: true,
  applyChange: applySceneChange,
  stageChecks: (doc, ctx) => checkSceneDocument(doc, ctx),
  stageView: (doc) => ({ scene: { settingsHash: sceneSettingsHash(doc) } }),
  copyInput: copySceneInput,
  outputChange: sceneOutputChange,
  async commitBlockers(doc, ctx) {
    const blockers = (await checkSceneDocument(doc, ctx, { pngs: true })).filter(({ level }) => level === 'block').map(({ text }) => text)
    if (doc.render && ctx.stage && (ctx.stage.id === render || ctx.stage.id === motion)) {
      const draft = await new StageStore<SceneDocument>(ctx.stage.asset, ctx.stage.id).readDraft()
      const pins = draft.origin?.inputs
      if (!pins || pins.length !== 1 || hashJson(pins[0]) !== hashJson(doc.render.input)) {
        blockers.push('작업본의 조명과 카메라 입력 판과 렌더에 기록한 판이 다릅니다. 쓸 판에서 다시 렌더해 주세요.')
      }
    }
    return blockers
  },
  async renderPreview(doc, { blobs, stage }, opts) {
    const set = doc.render?.pictureSet
    if (!set) return stage?.id === render || stage?.id === motion ? null : readScenePreview(doc, blobs)
    const [direction, index] = opts?.frame?.split('/') ?? [set.baseDirection, '0']
    const picture = set.directions.find(({ id }) => id === direction)?.frames[Number(index)]
    if (!picture) throw new Error('미리 볼 방향과 컷을 찾을 수 없습니다.')
    return blobs.get(picture.blob)
  },
  placeMarks(_doc, marks, { scale }) {
    return marks.map(({ x, y, width, height, label }) => ({ left: x * scale, top: y * scale, width: width * scale, height: height * scale, label }))
  },
  async output(doc, ctx) {
    if (!doc.render || (ctx.stage?.id !== render && ctx.stage?.id !== motion)) throw new Error('다른 에셋에서 쓸 렌더 세트를 먼저 확정해 주세요.')
    const [blocker] = await checkSceneRenderProvenance(doc, ctx)
    if (blocker) throw new Error(blocker.text)
    return { shape: 'picture-set', set: doc.render.pictureSet }
  },
  async exportFiles() {
    throw new Error('라이브러리에서 다른 에셋의 입력으로 렌더를 고르고 픽셀 또는 2D 에셋에서 마무리한 뒤 게임으로 보내 주세요.')
  }
}

/** Installs the method-owned script and AI adapters when their host starts. */
export function registerSceneWorkflow(hooks: Pick<DrawingMethod<SceneDocument>, 'stageScript' | 'runs'>): void {
  if (hooks.stageScript) sceneMethod.stageScript = hooks.stageScript
  const runs = hooks.runs
  if (!runs) return
  sceneMethod.runs = {
    ...runs,
    async take(base, ai, mine, detail, ctx) {
      const scope = asRecord(ctx.scope, '3D 실행 범위')
      if (scope.kind !== 'scene-edit') throw new Error('3D 값 편집 실행의 결과만 받아 주세요.')
      const stageId = ctx.run.target.stageId
      const paths = assertSceneAiPaths(scope.paths, stageId)
      assertSceneAiChange(base, ai, stageId, paths)
      const edits = await runs.take(base, ai, mine, detail, ctx)
      let merged = mine
      for (const edit of edits) merged = (await applySceneChange(merged, edit, ctx, 'forward')).doc
      assertSceneAiChange(mine, merged, stageId, paths)
      return edits
    }
  }
}
