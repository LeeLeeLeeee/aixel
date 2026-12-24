import { useEffect, useRef, useState } from 'react'
import type { RunChoice, RunResult, RunView } from '../../../shared/runs'
import type { StageResult, StageTarget } from '../../../shared/stages'
import type { UiPart, UiRunDetail, UiRunTask } from '../../../shared/ui'

type Reply = { ok: true; message: string | null } | { ok: false; error: string }

/** The newest AI request on the set, and its result while it waits to be taken. */
export function useUiRun({ target, runs, hash, applyStage, note }: {
  target: StageTarget; runs: RunView[]; hash: string | null
  applyStage: (result: StageResult, stageId: string) => void; note: (text: string | null) => void
}) {
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [review, setReview] = useState<{ runId: string; hash: string | null; result: RunResult } | null>(null)
  const run = runs.find(({ target: { stageId } }) => stageId === target.stageId)
  const waiting = run?.state === 'done' && run.decision === 'waiting'
  const runId = run?.runId
  const result = waiting && review?.runId === runId && review?.hash === hash ? review?.result ?? null : null

  useEffect(() => {
    if (!waiting || !runId) return
    let live = true
    void window.aixelRuns.runResult(runId).then((reply) => {
      if (!live) return
      if (!reply.ok) return note(reply.error)
      if (reply.result) setReview({ runId, hash, result: reply.result })
    })
    return () => { live = false }
  }, [waiting, runId, hash])

  async function act(work: () => Promise<Reply>): Promise<boolean> {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    note(null)
    try {
      const reply = await work()
      note(reply.ok ? reply.message : reply.error)
      return reply.ok
    } catch (error) {
      note(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return {
    busy, run, waiting, detail: result?.detail as UiRunDetail | undefined,
    going: run?.state === 'queued' || run?.state === 'running',
    failed: run?.state === 'failed' ? run : undefined,
    ask(part: UiPart, request: string, choice: RunChoice) {
      const task: UiRunTask = { kind: 'method', payload: { kind: 'ui-draw', part, request } }
      return act(() => window.aixelRuns.startRun({ target, task, worker: { type: 'cli', choice }, seenDraftHash: hash }))
    },
    take: () => act(async () => {
      if (!runId || !result) return { ok: false, error: 'AI 그림을 아직 읽는 중입니다.' }
      const reply = await window.aixelRuns.acceptRun({ runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [], detail: result.detail })
      if (reply.ok && reply.stage) applyStage({ ok: true, stage: reply.stage, message: reply.message }, target.stageId)
      return reply
    }),
    discard: () => act(async () => runId ? window.aixelRuns.discardRun(runId) : { ok: false, error: '버릴 그림이 없습니다.' }),
    cancel: () => act(async () => runId ? window.aixelRuns.cancelRun(runId) : { ok: false, error: '멈출 요청이 없습니다.' })
  }
}
