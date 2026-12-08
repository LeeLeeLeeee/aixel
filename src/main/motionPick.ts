/**
 * M11d-2 「이 캐릭터에 짓기」, the running part (design v4 6-2): each direction's 자세 검토 and 짓기 one after another
 * through the app's run queue, each result taken at once (the first cuts of a motion; nothing of a person's is
 * replaced), stopping where a person must decide (a refused pose review, a blocked plan, a failed run). A press
 * runs in the main process, so leaving the screen does not stop it; pressing again goes on from what is not built.
 */
import { notePickStop, readPick, resumePick, startPick } from '../core/stages/motionPick'
import { openMotion } from '../core/stages/motions'
import type { PickJob, PickRequest, PickStep } from '../shared/motions'
import type { RunWorker } from '../shared/runs'
import { runService } from './runner/service'

type AssetTarget = { root: string; assetId: string }
type PythonOptions = { resourceRoot: string; pythonPath?: string }

/** Presses going on now, by asset and name. */
const going = new Map<string, Promise<void>>()
const keyOf = (target: AssetTarget, name: string): string => `${target.root}\n${target.assetId}\n${name.toLowerCase()}`

export function pickGoing(target: AssetTarget, name: string): boolean {
  return going.has(keyOf(target, name))
}

/** The press's steps with the queue's state of each (queued, running) on top of what the files say. */
export function withRuns<J extends PickJob & { steps?: PickStep[] }>(target: AssetTarget, job: J): J & { running: boolean } {
  const runs = runService()
  const steps = job.steps?.map((step) => {
    const run = runs.active({ ...target, stageId: step.stageId })
    if (run?.state === 'queued') return { ...step, state: 'queued' as const, text: '자세 검토 대기 중' }
    if (run?.state === 'running') return { ...step, state: 'running' as const, text: '자세 검토와 짓기 중' }
    return step
  })
  return { ...job, ...(steps && { steps }), running: pickGoing(target, job.name) }
}

async function stop(target: AssetTarget, name: string, stageId: string | null, text: string, runId?: string): Promise<void> {
  await notePickStop(target, name, { stageId, text, at: new Date().toISOString(), ...(runId && { runId }) })
}

type Stopped = { text: string; runId?: string }

/** One direction: run its 자세 검토 and 짓기 and take the cuts. Returns why it stopped (and the failed run), or null when built. */
async function buildOne(target: AssetTarget, step: PickStep, worker: RunWorker, skipCutCleanup: boolean): Promise<Stopped | null> {
  const runs = runService()
  const stageTarget = { ...target, stageId: step.stageId }
  let run = runs.active(stageTarget)
  if (!run) {
    const view = await openMotion(stageTarget)
    if (view.model?.blocks.length) return { text: `${step.label} · 계획 검사에서 막힘: ${view.model.blocks.join(' / ')}` }
    const started = await runs.start({ target: stageTarget, task: { kind: 'stage', skipCutCleanup }, worker, seenDraftHash: view.draftHash })
    if (!started.ok) return { text: `${step.label} · ${started.error}` }
    run = started.run
  }
  const ended = run.state === 'done' ? run : await runs.settled(run.runId)
  if (!ended || ended.state !== 'done') {
    const why = ended?.failure ? [ended.failure.reason, ended.failure.detail].filter(Boolean).join(' · ') : ended?.cancelReason ?? '실행이 끝나지 않았습니다'
    return { text: `${step.label} · ${why}`, ...(ended && { runId: ended.runId }) }
  }
  if (ended.decision !== 'waiting') return null
  const result = await runs.result(ended.runId)
  if (!result) return { text: `${step.label} · 실행 결과를 읽지 못했습니다`, runId: ended.runId }
  const taken = await runs.accept({ runId: ended.runId, aiHash: result.aiHash, draftHash: result.draftHash, picks: [] })
  return taken.ok ? null : { text: `${step.label} · ${taken.error}`, runId: ended.runId }
}

async function go(target: AssetTarget, name: string, worker: RunWorker): Promise<void> {
  await notePickStop(target, name, null)
  const job = await readPick(target, name)
  if (!job) return
  for (const step of job.steps) {
    if (step.state === 'built') continue
    // A step stopped only by the press (its run failed) runs again; one stopped by its files waits on a person.
    if (step.state === 'stopped' && !step.retry) return stop(target, name, step.stageId, `${step.label} · ${step.text}`)
    const why = await buildOne(target, step, worker, job.skipCutCleanup === true)
    if (!why) continue
    // A refused pose review fails its run too; it is said as a refusal (open the direction), not as a run to log in to.
    const now = (await readPick(target, name))?.steps.find(({ stageId }) => stageId === step.stageId)
    if (now?.state === 'stopped' && !now.retry) return stop(target, name, step.stageId, `${step.label} · ${now.text}`)
    return stop(target, name, step.stageId, why.text, why.runId)
  }
}

/** Runs a press's directions in the background once `started` has written it; a press of the same name going on is not started twice. */
function run(target: AssetTarget, name: string, worker: RunWorker, started: () => Promise<{ job: PickJob; resumed: boolean }>): Promise<{ job: PickJob; resumed: boolean }> {
  const key = keyOf(target, name.trim().normalize('NFC'))
  if (going.has(key)) throw new Error('이 동작을 짓는 중입니다. 끝날 때까지 기다려 주세요')
  const answer = started()
  const running = answer
    .then(({ job }) => go(target, job.name, worker).catch((error: unknown) => stop(target, job.name, null, error instanceof Error ? error.message : String(error))))
    .catch(() => undefined)
    .finally(() => going.delete(key))
  going.set(key, running)
  return answer
}

/** 「이 캐릭터에 짓기」: starts a press (or goes on with the one of that name) and returns at once. */
export function pickMotion(target: AssetTarget, request: PickRequest, worker: RunWorker, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  return run(target, request.name, worker, () => startPick(target, request, options))
}

/** 「이어서 짓기」 (리뷰 1): goes on with the press `name` as it was started. */
export function resumePickMotion(target: AssetTarget, name: string, worker: RunWorker, options: PythonOptions): Promise<{ job: PickJob; resumed: boolean }> {
  return run(target, name, worker, () => resumePick(target, name, options))
}
