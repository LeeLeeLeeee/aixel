import { SCENE_STAGES, type SceneRenderTask } from '../../shared/scene'
import type { InputVersionRef, StageTarget } from '../../shared/stages'

export async function renderWithDefaults(target: StageTarget, modelHash: string): Promise<{ stageId: string; message: string }> {
  const { model, materials, camera, render } = SCENE_STAGES
  let stageId: string = model
  try {
    let previous: InputVersionRef | null = null
    for (const id of [model, materials, camera]) {
      stageId = id
      const step = { ...target, stageId }
      // Opening prepares a copy of the preceding version if this stage is new.
      const opened = await window.aixelStages.openStage(step)
      if (!opened.ok) throw new Error(opened.error)
      const { draft, confirmWhy, confirmReason, heldWhy, activeRunId, versions } = opened.stage
      const why = heldWhy ?? confirmWhy ?? confirmReason?.text
      if (why) throw new Error(why)
      if (activeRunId) throw new Error('실행 결과 · 받기 또는 버리기')
      if (versions.length) throw new Error('확정한 판 있음 · 현재 단계에서 이어서')
      if (!draft) throw new Error('확정할 작업본 없음')

      if (previous) {
        const start = draft.startedFrom
        if (start?.stageId !== previous.stageId || start.version !== previous.version || start.hash !== previous.hash) {
          throw new Error('작업본의 시작 판이 다름 · 입력 판 확인')
        }
        if (draft.documentHash !== previous.hash) throw new Error('고친 작업본 있음 · 확인 후 확정')
      } else {
        const editor = await window.aixelScene.open(step)
        if (!editor.ok) throw new Error(editor.error)
        if (draft.documentHash !== modelHash || editor.value.hash !== modelHash) {
          throw new Error('모델 바뀜 · 작업본 확인')
        }
        if (editor.value.undoId) throw new Error('고친 모델 있음 · 확인 후 확정')
      }

      const confirmed = await window.aixelStages.confirmStage(step, draft.documentHash)
      if (!confirmed.ok) throw new Error(confirmed.error)
      const version = confirmed.stage.versions.at(-1)
      if (!version) throw new Error('확정한 판 읽기 실패')
      previous = { assetId: target.assetId, stageId, version: version.version, hash: version.documentHash }
    }

    stageId = render
    const renderTarget = { ...target, stageId }
    const opened = await window.aixelStages.openStage(renderTarget)
    if (!opened.ok) throw new Error(opened.error)
    if (opened.stage.heldWhy) throw new Error(opened.stage.heldWhy)
    if (opened.stage.activeRunId || opened.stage.draft || opened.stage.versions.length) {
      throw new Error('렌더 작업 있음 · 현재 단계에서 이어서')
    }
    const inputs = await window.aixelScene.renderInputs(renderTarget)
    if (!inputs.ok) throw new Error(inputs.error)
    const input = inputs.value.at(-1)
    if (!input || input.version !== previous?.version || input.hash !== previous.hash) {
      throw new Error('렌더 입력 판 불일치 · 조명과 카메라 판 확인')
    }
    const take = input.takes.find(({ kind }) => kind === 'still')
    if (!take) throw new Error('정지 계획 없음 · 조명과 카메라에서 추가')
    const payload: SceneRenderTask = {
      scope: 'all', takeId: take.id,
      input: { assetId: target.assetId, stageId: camera, version: input.version, hash: input.hash }
    }
    const started = await window.aixelRuns.startRun({
      target: renderTarget, task: { kind: 'method', payload },
      worker: { type: 'app', job: 'render', name: opened.stage.def.label },
      seenDraftHash: null, inputVersion: input.version
    })
    if (!started.ok) throw new Error(started.error)
    return { stageId, message: started.message ?? '기본값 렌더 요청함 · 결과 확인 후 확정' }
  } catch (error) {
    return { stageId, message: `기본값 진행 멈춤 · ${error instanceof Error ? error.message : String(error)}` }
  }
}
