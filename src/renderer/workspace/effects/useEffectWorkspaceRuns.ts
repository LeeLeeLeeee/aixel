import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE } from '../../../shared/kinds'
import type { RunChoice, RunResult, RunView } from '../../../shared/runs'
import type { RedoRequest, StageResult, StageTarget, StageView } from '../../../shared/stages'

const isCutRun = (run: RunView): boolean =>
  run.target.stageId === EFFECT_FRAMES_STAGE && run.task.kind === 'redo' &&
  (run.task.redo.kind === 'restart' || (run.task.redo.kind === 'cuts' && (!!run.task.redo.between || run.task.redo.extendFrom !== undefined)))
const isFinish = (run: RunView): boolean =>
  run.target.stageId === EFFECT_FINISH_STAGE && run.task.kind === 'stage' && !!run.task.effectWorkspaceFinish
const waiting = (run?: RunView) => run?.state === 'done' && run.decision === 'waiting'
const inFlight = (run?: RunView) => run?.state === 'queued' || run?.state === 'running'

export function useEffectWorkspaceRuns({ target, frames, finish, runs, applyStage, note }: {
  target: StageTarget
  frames: StageView
  finish: StageView
  runs: RunView[]
  applyStage(result: StageResult, stageId: string): void
  note(message: string): void
}) {
  const [latest, setLatest] = useState<RunView[]>([])
  const [busy, setBusy] = useState(false)
  const [finishError, setFinishError] = useState<{ hash: string | undefined; message: string } | null>(null)
  const pending = useRef(false)
  const autoTried = useRef(new Set<string>())
  const [review, setReview] = useState<{ runId: string; revision: string; result: RunResult } | null>(null)
  const all = [...runs, ...latest.filter((local) => !runs.some(({ runId }) => runId === local.runId))]
    .sort((a, b) => b.number - a.number)
  const update = (run: RunView) => setLatest((list) => [run, ...list.filter((item) => item.target.stageId !== run.target.stageId)])
  const latestFrameRun = all.find(({ target, task }) => target.stageId === EFFECT_FRAMES_STAGE && task.kind !== 'check')
  const waitingCut = !inFlight(latestFrameRun) ? all.find((run) => isCutRun(run) && waiting(run)) : undefined
  const cutRun = waitingCut ?? (latestFrameRun && isCutRun(latestFrameRun) ? latestFrameRun : undefined)
  const revision = JSON.stringify([frames.draft?.documentHash, frames.upstream.map(({ latest }) => latest)])
  const finishRun = all.find(isFinish)
  const finishTarget = { ...target, stageId: EFFECT_FINISH_STAGE }
  const frameVersion = frames.versions.at(-1)
  const finishVersion = finish.versions.at(-1)
  const fromCurrentFrames = (inputs: { stageId: string; version: number }[] | undefined) => !!frameVersion &&
    inputs?.some(({ stageId, version }) => stageId === EFFECT_FRAMES_STAGE && version === frameVersion.version)
  const complete = !!frames.draft?.matchesLatest && finish.state === 'confirmed' && fromCurrentFrames(finishVersion?.inputs)
  const finishForCurrent = fromCurrentFrames(finishRun?.inputs) ? finishRun : undefined
  const staleFinish = finishRun && !finishForCurrent && waiting(finishRun) ? finishRun : undefined
  const result = waiting(cutRun) && review?.runId === cutRun?.runId && review?.revision === revision ? review.result : null
  const editingBlocked = busy || inFlight(finishRun) || waiting(finishRun)

  async function once(action: () => Promise<void>, finishing = false) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    if (finishing) setFinishError(null)
    try {
      await action()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (finishing) setFinishError({ hash: frames.draft?.documentHash, message })
      else note(message)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function stage(result: StageResult, stageId: string): StageView {
    applyStage(result, stageId)
    if (!result.ok) throw new Error(result.error)
    return result.stage
  }

  useEffect(() => {
    if (!cutRun || !waiting(cutRun)) return
    let live = true
    const runId = cutRun.runId
    void window.aixelRuns.runResult(runId).then((reply) => {
      if (!live) return
      if (!reply.ok) return note(reply.error)
      if (reply.result) setReview({ runId, revision, result: reply.result })
    })
    return () => { live = false }
  }, [cutRun?.runId, cutRun?.decision, revision])

  const accept = async (runId: string, value: RunResult) => {
    const reply = await window.aixelRuns.acceptRun({ runId, aiHash: value.aiHash, draftHash: value.draftHash, picks: [] })
    if (!reply.ok) throw new Error(reply.error)
    update(reply.run)
    if (reply.stage) stage({ ok: true, stage: reply.stage, message: reply.message }, reply.stage.def.id)
    return reply.stage
  }

  const finishNow = (run: RunView) => once(async () => {
    let current: StageView | null = null
    if (waiting(run)) {
      const reply = await window.aixelRuns.runResult(run.runId)
      if (!reply.ok) throw new Error(reply.error)
      if (!reply.result) throw new Error('마무리 결과를 읽지 못했습니다.')
      current = await accept(run.runId, reply.result)
    }
    current ??= stage(await window.aixelStages.readStage(finishTarget), EFFECT_FINISH_STAGE)
    if (!current.draft) throw new Error('마무리 작업본이 없습니다.')
    if (current.draft.matchesLatest) return
    stage(await window.aixelStages.confirmStage(finishTarget, current.draft.documentHash), EFFECT_FINISH_STAGE)
    note('마무리 완료')
  }, true)

  const autoFinish = useEffectEvent((run: RunView) => {
    if (pending.current || autoTried.current.has(run.runId)) return
    autoTried.current.add(run.runId)
    void finishNow(run)
  })
  useEffect(() => {
    if (!busy && finishForCurrent && waiting(finishForCurrent)) autoFinish(finishForCurrent)
  }, [busy, finishForCurrent?.runId, finishForCurrent?.state, finishForCurrent?.decision])

  function startFinish() {
    if (staleFinish) return
    if (finishForCurrent && waiting(finishForCurrent)) return finishNow(finishForCurrent)
    if (frames.draft?.matchesLatest && finishForCurrent?.decision === 'accepted' && finish.draft && !finish.draft.matchesLatest &&
        finish.upstream.length === 0) return finishNow(finishForCurrent)
    return once(async () => {
      if (!frames.draft) throw new Error('프레임 작업본이 없습니다.')
      if (!frames.draft.matchesLatest) {
        stage(await window.aixelStages.confirmStage(target, frames.draft.documentHash), EFFECT_FRAMES_STAGE)
      }
      let current = stage(await window.aixelStages.openStage(finishTarget), EFFECT_FINISH_STAGE)
      if (current.upstream.some(({ key }) => key === EFFECT_FRAMES_STAGE)) {
        current = stage(await window.aixelStages.chooseUpstream(finishTarget, EFFECT_FRAMES_STAGE, 'restart'), EFFECT_FINISH_STAGE)
      }
      const reply = await window.aixelRuns.startRun({
        target: finishTarget, task: { kind: 'stage', effectWorkspaceFinish: true },
        worker: { type: 'app', job: 'script', name: '마무리' }, seenDraftHash: current.draft?.documentHash ?? null
      })
      if (!reply.ok) throw new Error(reply.error)
      update(reply.run)
    }, true)
  }

  return {
    busy, complete, editingBlocked, cutRun, staleFinish, finishRun: finishForCurrent ?? (inFlight(finishRun) || waiting(finishRun) ? finishRun : undefined),
    finishError: finishError?.hash === frames.draft?.documentHash ? finishError?.message : undefined, result, startFinish,
    async request(redo: Extract<RedoRequest, { kind: 'cuts' | 'restart' }>, choice: RunChoice, hash: string | null) {
      let started = false
      await once(async () => {
        const reply = await window.aixelRuns.startRun({
          target, task: { kind: 'redo', redo }, worker: { type: 'cli', choice }, seenDraftHash: hash
        })
        if (!reply.ok) throw new Error(reply.error)
        update(reply.run)
        started = true
      })
      return started
    },
    take: () => cutRun && result && once(async () => { await accept(cutRun.runId, result) }),
    discard: (run: RunView) => once(async () => {
      const reply = await window.aixelRuns.discardRun(run.runId)
      if (!reply.ok) throw new Error(reply.error)
      update(reply.run)
      if (isFinish(run)) setFinishError(null)
    }),
    cancel: (run: RunView) => once(async () => {
      const reply = await window.aixelRuns.cancelRun(run.runId)
      if (!reply.ok) throw new Error(reply.error)
    })
  }
}
