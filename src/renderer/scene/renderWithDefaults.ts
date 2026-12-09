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
      if (activeRunId) throw new Error('이 단계의 실행 결과를 먼저 처리해 주세요.')
      if (versions.length) throw new Error('이미 확정한 판이 있습니다. 이 단계에서 이어서 작업해 주세요.')
      if (!draft) throw new Error('확정할 작업본이 없습니다.')

      if (previous) {
        const start = draft.startedFrom
        if (start?.stageId !== previous.stageId || start.version !== previous.version || start.hash !== previous.hash) {
          throw new Error('작업본이 앞 단계의 다른 판에서 시작했습니다. 쓸 판을 확인해 주세요.')
        }
        if (draft.documentHash !== previous.hash) throw new Error('고친 작업본이 있습니다. 확인한 뒤 확정해 주세요.')
      } else {
        const editor = await window.aixelScene.open(step)
        if (!editor.ok) throw new Error(editor.error)
        if (draft.documentHash !== modelHash || editor.value.hash !== modelHash) {
          throw new Error('화면을 연 뒤 모델이 바뀌었습니다. 작업본을 확인해 주세요.')
        }
        if (editor.value.undoId) throw new Error('고친 모델이 있습니다. 확인한 뒤 확정해 주세요.')
      }

      const confirmed = await window.aixelStages.confirmStage(step, draft.documentHash)
      if (!confirmed.ok) throw new Error(confirmed.error)
      const version = confirmed.stage.versions.at(-1)
      if (!version) throw new Error('방금 확정한 판을 찾지 못했습니다.')
      previous = { assetId: target.assetId, stageId, version: version.version, hash: version.documentHash }
    }

    stageId = render
    const renderTarget = { ...target, stageId }
    const opened = await window.aixelStages.openStage(renderTarget)
    if (!opened.ok) throw new Error(opened.error)
    if (opened.stage.heldWhy) throw new Error(opened.stage.heldWhy)
    if (opened.stage.activeRunId || opened.stage.draft || opened.stage.versions.length) {
      throw new Error('이미 진행 중이거나 만든 렌더가 있습니다. 이 단계에서 이어서 작업해 주세요.')
    }
    const inputs = await window.aixelScene.renderInputs(renderTarget)
    if (!inputs.ok) throw new Error(inputs.error)
    const input = inputs.value.at(-1)
    if (!input || input.version !== previous?.version || input.hash !== previous.hash) {
      throw new Error('이 단계에서 사용할 조명과 카메라 판을 확인해 주세요.')
    }
    const take = input.takes.find(({ kind }) => kind === 'still')
    if (!take) throw new Error('이 조명과 카메라 판에 정지 렌더 계획이 없습니다.')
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
    return { stageId, message: started.message ?? '기본값으로 렌더를 요청했습니다. 결과를 보고 확정해 주세요.' }
  } catch (error) {
    return { stageId, message: `기본값 실행을 멈췄습니다. ${error instanceof Error ? error.message : String(error)}` }
  }
}
