import { SCENE_METHOD, SCENE_STAGES, type SceneDocument } from '../../../shared/scene'
import type { StageDef } from '../../../shared/stages'
import { hashJson } from '../../hash'
import type { DrawingMethod, MethodContext } from '../../method'
import { StageStore } from '../../stage'
import { applySceneChange } from './changes'
import { checkSceneDocument } from './checks'
import { parseSceneDocument, sceneSettingsHash } from './document'
import { copySceneInput, sceneOutputChange } from './upstream'
import { readScenePreview } from './preview'

const { model, materials, camera, render, motion } = SCENE_STAGES
const stages: StageDef[] = [
  { id: model, label: '01 모델', runner: 'human', inputs: [], candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: materials, label: '02 재질', runner: 'human', redoRunner: 'ai', inputs: [model], copyInput: true, candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: camera, label: '03 조명과 카메라', runner: 'human', redoRunner: 'ai', inputs: [materials], copyInput: true, candidates: false, editable: true, branch: 'base', autoNext: null },
  { id: render, label: '04 렌더', runner: 'script', inputs: [camera], candidates: false, editable: false, branch: 'base', autoNext: null },
  { id: motion, label: '05 동작', runner: 'script', inputs: [camera], candidates: false, editable: false, branch: 'base', autoNext: null }
]

async function sceneBlockers(doc: SceneDocument, ctx: MethodContext): Promise<string[]> {
  return (await checkSceneDocument(doc, ctx)).filter(({ level }) => level === 'block').map(({ text }) => text)
}

export const sceneMethod: DrawingMethod<SceneDocument> = {
  id: SCENE_METHOD,
  label: '3D',
  exportStage: render,
  graph: (asset) => ({ kind: asset.meta.kind, method: SCENE_METHOD, exportStage: render, stages }),
  parseDocument: parseSceneDocument,
  versionDocument: (doc) => doc,
  typedEdits: true,
  applyChange: applySceneChange,
  stageChecks: checkSceneDocument,
  stageView: (doc) => ({ scene: { settingsHash: sceneSettingsHash(doc) } }),
  copyInput: copySceneInput,
  outputChange: sceneOutputChange,
  async commitBlockers(doc, ctx) {
    const blockers = await sceneBlockers(doc, ctx)
    if (doc.render && ctx.stage && (ctx.stage.id === render || ctx.stage.id === motion)) {
      const draft = await new StageStore<SceneDocument>(ctx.stage.asset, ctx.stage.id).readDraft()
      const pins = draft.origin?.inputs
      if (!pins || pins.length !== 1 || hashJson(pins[0]) !== hashJson(doc.render.input)) {
        blockers.push('작업본의 03 입력 판과 렌더에 기록한 판이 다릅니다. 쓸 판에서 다시 렌더해 주세요.')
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
    if (!doc.render || ctx.stage?.id !== render) throw new Error('다른 에셋에서 쓸 04 렌더 세트를 먼저 확정해 주세요.')
    const blockers = await sceneBlockers(doc, ctx)
    if (blockers.length) throw new Error(blockers[0])
    return { shape: 'picture-set', set: doc.render.pictureSet }
  },
  async exportFiles() {
    throw new Error('라이브러리에서 다른 에셋의 입력으로 04 렌더를 고르고 픽셀 또는 2D 에셋에서 마무리한 뒤 게임으로 보내 주세요.')
  }
}

/** Installs the method-owned script and AI adapters when their host starts. */
export function registerSceneWorkflow(hooks: Pick<DrawingMethod<SceneDocument>, 'stageScript' | 'runs'>): void {
  if (hooks.stageScript) sceneMethod.stageScript = hooks.stageScript
  if (hooks.runs) sceneMethod.runs = hooks.runs
}
